import { createHash } from 'node:crypto';
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brands, productGroups, additionalProducts, alternativeColors, demoNote } from './design.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] ?? '--check';
if (process.argv.length > 3 || !['--check', '--apply', '--verify'].includes(mode)) {
  throw Error('Usage: node import.mjs [--check | --apply | --verify]');
}
const origin = process.env.SREZ_DEMO_ORIGIN ?? 'http://localhost:5175';
const local = origin === 'http://localhost:5175';
if (!local && (origin !== 'https://srez.remz.biz' || process.env.SREZ_DEMO_CONFIRM !== origin)) {
  throw Error('Live target requires the exact HTTPS origin and SREZ_DEMO_CONFIRM');
}
const credentialsPath = process.env.SREZ_DEMO_CREDENTIALS;
const statePath = process.env.SREZ_DEMO_STATE;
const source = JSON.parse(await readFile(resolve(root, 'product-source.json'), 'utf8'));
const sourceProducts = new Map([...source.products, ...additionalProducts].map(p => [p.key, p]));
const slugFor = brand => 'srez-demo-v4-' + brand.key;
const files = new Map();
const checksums = new Set();
const counts = {};

async function checkImage(path) {
  if (files.has(path)) return;
  if (!/^(images|editorial|logos)\/[a-z0-9-]+\.png$/.test(path)) throw Error('Invalid asset path');
  const asset = await readFile(resolve(root, path));
  if (asset.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || asset.length > 5 * 1024 * 1024) {
    throw Error('Invalid PNG: ' + path);
  }
  const digest = createHash('sha256').update(asset).digest('hex');
  if (checksums.has(digest)) throw Error('Repeated image: ' + path);
  checksums.add(digest);
  files.set(path, asset);
}

for (const brand of brands) {
  await checkImage('logos/' + brand.key + '.png');
  await checkImage('editorial/' + brand.key + '-hero.png');
  await checkImage('editorial/' + brand.key + '-detail.png');
  for (const key of productGroups[brand.key]) {
    const product = sourceProducts.get(key);
    if (!product || !Number.isSafeInteger(product.price_kopecks) || product.price_kopecks <= 0 ||
      !Array.isArray(product.sizes) || !product.sizes.length) throw Error('Invalid product: ' + key);
    await checkImage(product.image);
    const extra = alternativeColors[key];
    if (extra) await checkImage('images/' + extra[1] + '.png');
    counts[product.category] = (counts[product.category] ?? 0) + 1;
  }
}
const productCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
if (brands.length !== 5 || productCount !== 23 || Object.keys(counts).length !== 7 ||
  Object.values(counts).some(count => count < 3) || files.size !== 43) throw Error('Incomplete collection');
if (mode === '--check') {
  console.log(JSON.stringify({ brands: brands.length, products: productCount, images: files.size, counts }));
  process.exit(0);
}

let token = '';
async function call(method, path, body, authenticated = true) {
  const headers = { Origin: origin };
  if (authenticated && token) headers.Authorization = 'Bearer ' + token;
  const binary = Buffer.isBuffer(body);
  if (body !== undefined) headers['Content-Type'] = binary ? 'image/png' : 'application/json';
  const response = await fetch(origin + '/api' + path, {
    method, headers, body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) {
    const message = (await response.json().catch(() => null))?.error;
    throw Error(method + ' ' + path + ' → ' + response.status +
      (typeof message === 'string' ? ' (' + message + ')' : ''));
  }
  return response.status === 204 ? undefined : response.json();
}

const managedImage = /^\/media\/assets\/[1-9]\d*\/content$/;
async function verifyPublicCatalog() {
  const images = new Set();
  let variants = 0;
  let zeroStock = 0;
  for (const fixture of brands) {
    const brand = await call('GET', '/brands/' + slugFor(fixture), undefined, false);
    if (brand.name !== fixture.name || brand.page?.schema_version !== 4 ||
      brand.page.header?.mode !== 'custom' || brand.page.typography?.preset !== fixture.type[0] ||
      brand.page.blocks.map(b => b.id).join(',') !== fixture.order.join(',') ||
      brand.page.blocks.find(b => b.id === 'editorial')?.layout !== fixture.edit[1]) {
      throw Error('Unexpected public composition: ' + fixture.name);
    }
    images.add(brand.logo_url).add(brand.banner_url);
    for (const block of brand.page.blocks) {
      const campaign = block.campaign?.desktop_media_id;
      if (campaign) images.add('/media/assets/' + campaign + '/content');
      for (const image of block.content.images ?? []) images.add('/media/assets/' + image.media_id + '/content');
    }
    const products = await call('GET', '/products?brand_id=' + brand.id + '&limit=50', undefined, false);
    const expected = productGroups[fixture.key];
    if (products.length !== expected.length) throw Error('Unexpected product count: ' + fixture.name);
    for (const key of expected) {
      const source = sourceProducts.get(key);
      const card = products.find(product => product.name === source.name);
      if (!card || card.price_kopecks !== source.price_kopecks) throw Error('Missing product: ' + key);
      const product = await call('GET', '/products/' + card.id, undefined, false);
      const extra = alternativeColors[key];
      if (!product.description?.includes(demoNote)) throw Error('Missing product demo label: ' + key);
      if (product.colors.length !== (extra ? 2 : 1)) throw Error('Unexpected colors: ' + key);
      for (const color of product.colors) {
        if (color.images.length !== 1 || !color.variants.length) throw Error('Incomplete product: ' + key);
        images.add(color.images[0]);
        variants += color.variants.length;
        zeroStock += color.variants.filter(variant => variant.stock === 0).length;
      }
    }
    console.log(fixture.name + ' · V4 · ' + products.length + ' products');
  }
  for (const path of images) {
    if (!managedImage.test(path ?? '')) throw Error('Missing managed image: ' + path);
    const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/') ||
      (await response.arrayBuffer()).byteLength === 0) throw Error('Image unavailable: ' + path);
  }
  console.log(JSON.stringify({ verified: { brands: brands.length, products: productCount,
    publicImages: images.size, variants, zeroStock } }));
}

if (mode === '--verify') {
  await verifyPublicCatalog();
  process.exit(0);
}
if (!credentialsPath || !statePath) throw Error('Set SREZ_DEMO_CREDENTIALS and SREZ_DEMO_STATE to private file paths');
if (resolve(credentialsPath) === resolve(statePath)) throw Error('Credentials and state must be separate');
const credentials = JSON.parse(await readFile(credentialsPath, 'utf8'));
if (!/^srez_demo_[a-z0-9_]+$/.test(credentials.identifier ?? '') || !credentials.password) {
  throw Error('A confirmed dedicated srez_demo_* username is required');
}
let state;
try {
  state = JSON.parse(await readFile(statePath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = { origin, owner: credentials.identifier, brands: {} };
}
if (state.origin !== origin || state.owner !== credentials.identifier || !state.brands) throw Error('State target or owner mismatch');
async function save() {
  await mkdir(dirname(resolve(statePath)), { recursive: true });
  await writeFile(statePath + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(statePath + '.tmp', statePath);
}

token = (await call('POST', '/auth/login', credentials, false)).access_token;
if (!token) throw Error('Missing access token');
const mine = await call('GET', '/me/brands');
const targetSlugs = new Set(brands.map(slugFor));
if (mine.some(entry => entry.role !== 'owner' || !targetSlugs.has(entry.brand.slug))) {
  throw Error('The account has non-demo brand memberships');
}
const active = await call('GET', '/brands', undefined, false);
if (active.some(brand => targetSlugs.has(brand.slug) && !mine.some(entry => entry.brand.id === brand.id))) {
  throw Error('A public demo slug is already owned by a different account');
}
for (const entry of mine) {
  if (state.brands[entry.brand.slug]?.id !== entry.brand.id) {
    throw Error('Existing demo brand requires its original private state file: ' + entry.brand.slug);
  }
}

async function upload(target, path) {
  const bytes = files.get(path);
  const ticket = await call('POST', '/media/uploads', { ...target, content_type: 'image/png', size_bytes: bytes.length });
  if (!/^\/media\/uploads\/[1-9]\d*\/content$/.test(ticket.content_url)) throw Error('Unexpected media ticket');
  const result = await call('PUT', ticket.content_url, bytes);
  if (result.state !== 'complete' || result.asset?.state !== 'ready') throw Error('Media is not ready: ' + path);
  return result.media_id ?? result.asset.id;
}

function makePage(brand, media) {
  const [background, text, accent] = brand.theme;
  const [headerBackground, headerText, shape, logoAlign] = brand.header;
  const [preset, font, typeSize, weight, tracking, align] = brand.type;
  const [heroLayout, heroSize, heroTitle, horizontal, vertical, overlay, x] = brand.hero;
  const [editType, editLayout, editTitle, editText, editColumns, editBackground, editInk] = brand.edit;
  const [catalogTitle, catalogBackground, catalogInk, card, border] = brand.catalog;
  const isTypographic = heroLayout === 'typographic';
  const campaign = { heading: 'custom', title: heroTitle, horizontal, vertical };
  if (!isTypographic) Object.assign(campaign, { desktop_media_id: media.hero,
    desktop_crop: { x, y: 0.5 }, mobile_crop: { x, y: 0.42 }, overlay });
  const campaignPhoto = { media_id: media.hero, ratio: 'landscape', alt: brand.photoAlt[0], crop: { x, y: 0.5 } };
  const detailPhoto = { media_id: media.detail, ratio: 'landscape', alt: brand.photoAlt[1] };
  const editorial = {
    id: 'editorial', type: editType, layout: editLayout,
    content: { source: 'editorial', title: editTitle, text: editText, images: [detailPhoto] },
    section_style: { mode: 'custom', background: editBackground, text: editInk,
      width: editType === 'image' ? 'full' : 'contained', gutter: editType === 'image' ? 'flush' : 'wide' },
  };
  if (editType === 'photo-text') {
    editorial.content.columns = editColumns;
    editorial.composition = { vertical: 'center', text_width: 'narrow', spacing: 'compact' };
  } else if (editType === 'editorial-grid') {
    editorial.content.images = [{ ...campaignPhoto, ratio: 'portrait' }, detailPhoto];
    editorial.content.gap = 'normal';
    editorial.photo_grid = { columns: editColumns, mirror: false, align: 'center', offset: 'second' };
  } else if (editType === 'horizontal-gallery' || editType === 'vertical-gallery') {
    editorial.content.images = [campaignPhoto, { ...detailPhoto, ratio: 'wide' }];
    editorial.content.gap = editType === 'horizontal-gallery' ? 'tight' : 'loose';
  }
  const blocks = {
    hero: { id: 'hero', type: 'hero', layout: heroLayout, content: { source: 'campaign', size: heroSize }, campaign },
    story: { id: 'story', type: 'story', layout: brand.key === 'shov' ? 'centered' : 'text',
      content: { source: 'brand_story' }, composition: { text_width: 'narrow', spacing: 'spacious' } },
    products: { id: 'products', type: 'products', layout: 'grid', content: { source: 'brand_catalog' },
      catalog: { mode: 'custom', background: catalogBackground, text: catalogInk,
        card, border, heading: 'custom', title: catalogTitle } },
    editorial,
  };
  return { schema_version: 4, appearance: { background_color: background, text_color: text, accent_color: accent },
    header: { mode: 'custom', background: headerBackground, text: headerText, border: 'none',
      logo: { shape, align: logoAlign, size: shape === 'wide' ? 'large' : 'medium', padding: 'small',
        background: 'transparent', border: 'none' } },
    typography: { preset, heading_font: font, body_font: preset === 'mono' ? 'mono' : 'sans', size: typeSize, weight, tracking, align },
    blocks: brand.order.map(key => blocks[key]) };
}

async function addProducts(fixture, brandID) {
  const existing = await call('GET', '/brands/' + brandID + '/products/manage');
  const allowed = new Set(productGroups[fixture.key].map(key => sourceProducts.get(key).name));
  if (existing.some(product => !allowed.has(product.name))) throw Error('Non-demo product in ' + fixture.name);
  for (const [order, key] of productGroups[fixture.key].entries()) {
    const item = sourceProducts.get(key);
    let product = existing.find(row => row.name === item.name);
    if (!product) product = await call('POST', '/products', { brand_id: brandID, name: item.name,
      price_kopecks: item.price_kopecks, category: item.category, materials: item.materials,
      description: demoNote + ' ' + item.description });
    if (product.status === 'published') continue;
    if (product.status !== 'draft') throw Error('Expected demo draft product: ' + key);
    const path = '/products/' + product.id;
    const colors = await call('GET', path + '/colors');
    const alternate = alternativeColors[key];
    const options = [{ name: item.color, file: item.image, sizes: item.sizes,
      stock: item.sizes.map((_, index) => [5, 13, 1, 0, 7, 3][(index + order) % 6]) }];
    if (options[0].stock.every(n => n === 0)) options[0].stock[0] = 4;
    if (alternate) options.push({ name: alternate[0], file: 'images/' + alternate[1] + '.png',
      sizes: item.sizes.slice(0, alternate[2].length), stock: alternate[2] });
    for (const [colorOrder, option] of options.entries()) {
      const color = colors.find(row => row.color === option.name) ??
        await call('POST', path + '/colors', { color: option.name });
      const colorPath = path + '/colors/' + color.id;
      const photos = await call('GET', colorPath + '/images');
      if (!photos.length) await upload({ purpose: 'product_image', product_id: product.id, color_id: color.id }, option.file);
      const variants = await call('GET', colorPath + '/variants');
      for (const [index, size] of option.sizes.entries()) {
        if (!variants.some(row => row.size === size)) await call('POST', colorPath + '/variants', {
          size, stock: option.stock[index], sku: 'DEMO4-' + key.toUpperCase() + '-' + (colorOrder + 1) + '-' + (index + 1),
        });
      }
    }
    await call('POST', path + '/publish', {});
  }
}

for (const fixture of brands) {
  const slug = slugFor(fixture);
  const owned = mine.find(entry => entry.brand.slug === slug);
  const brand = owned?.brand ?? await call('POST', '/brands', { name: fixture.name, slug });
  const record = state.brands[slug] ??= { id: brand.id, media: {} };
  await save();
  const pagePath = '/brands/' + brand.id + '/page';
  const current = await call('GET', pagePath + '/manage');
  if (current.max_write_version < 4) throw Error('Target has not enabled V4 writes. Stopped before media upload.');
  if (!current.published || current.published.schema_version !== 4) {
    if (current.draft.schema_version === 4 && current.revision !== record.savedRevision) {
      throw Error('Unrecognized V4 draft. Current revision preserved: ' + slug);
    }
    const heroPath = 'editorial/' + fixture.key + '-hero.png';
    const config = makePage(fixture, {});
    await call('PATCH', '/brands/' + brand.id, { description: fixture.description + ' ' + demoNote, appearance: config.appearance });
    if (!brand.logo_url) await upload({ brand_id: brand.id, purpose: 'brand_logo' }, 'logos/' + fixture.key + '.png');
    if (!brand.banner_url) await upload({ brand_id: brand.id, purpose: 'brand_banner' }, heroPath);
    const editableMedia = new Set(current.media_ids ?? []);
    for (const [role, file] of Object.entries({ hero: heroPath, detail: 'editorial/' + fixture.key + '-detail.png' })) {
      if (!editableMedia.has(record.media[role])) {
        record.media[role] = await upload({ brand_id: brand.id, purpose: 'brand_editorial_image' }, file);
        await save();
      }
    }
    if (current.draft.schema_version !== 4) {
      const saved = await call('PUT', pagePath + '/draft', { revision: current.revision, config: makePage(fixture, record.media) });
      record.savedRevision = saved.revision;
      await save();
    }
    await call('POST', pagePath + '/publish', { revision: record.savedRevision });
  }
  if (brand.status === 'draft') await call('POST', '/brands/' + brand.id + '/publish', {});
  else if (brand.status !== 'active') throw Error('Demo brand is no longer active: ' + slug);
  await addProducts(fixture, brand.id);
  console.log('Prepared ' + fixture.name + ': ' + productGroups[fixture.key].length + ' products');
}
await verifyPublicCatalog();
