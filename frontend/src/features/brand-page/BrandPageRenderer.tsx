import { inheritedSurface } from '../../lib/brand-surface';
import { CampaignPlayer } from './LocalVideo';
import { ShopLookView } from './ShopLook';
import type { ProductCard } from '../../lib/types';
import { CustomSectionView } from './LocalSection';
import { CollectionPreview, useSelectionProducts } from './LocalCollection';
import { resolveBlockStyle } from '../../lib/brand-global-style';
import { HeroMedia } from './ResponsiveMedia';
import { CampaignHero } from './CampaignHero';
import {
  brandCatalogStyle,
  brandSectionStyle,
  typographyAttributes,
  storefrontButtonColors,
} from './IdentityStyles';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/ui';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { mediaURL } from '../../lib/media';
import { useSyncExternalStore } from 'react';
import { brandPalette, phoneBlocks } from '../../lib/brand-page';
import type { BrandPageBlock, BrandPageConfig } from '../../lib/brand-page';
import type { Brand } from '../../lib/types';
import { Pagination, ProductCollection } from '../storefront/shared';
import { CompositionPair, compositionAttributes } from './Composition';
import { EditorialBlock, EditorialPhoto } from './EditorialBlocks';
import './brand-page.css';
import './editorial.css';
import './composition.css';

export function useBrandPageProducts(brandID: number, page: string, limit = '12') {
  return useLoad(
    (signal) =>
      api.products(
        new URLSearchParams({ brand_id: String(brandID), limit, sort: 'newest', page }),
        signal,
      ),
    [brandID, page, limit],
  );
}

function ProductSelection({
  brandID,
  block,
  preview,
  attributes,
}: {
  brandID: number;
  block: BrandPageBlock;
  preview: boolean;
  attributes: ReturnType<typeof compositionAttributes>;
}) {
  const ids = block.content.product_ids ?? [];
  const result = useSelectionProducts(brandID, ids);
  if (!preview && !result.data?.length) return null;
  return (
    <CollectionPreview
      attributes={attributes}
      value={{ heading: block.content.title ?? '', ids }}
      products={result.data ?? []}
      preview={preview}
    />
  );
}

const phoneQuery = '(max-width: 550px)';
function subscribePhone(update: () => void) {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
const isPhone = () => window.matchMedia(phoneQuery).matches;

export function BrandPageRenderer({
  brand,
  config,
  products,
  onPage,
  actions,
  preview,
  selectedPin,
  lookProducts,
  previewSlots,
  selectedID,
}: {
  brand: Brand;
  config: BrandPageConfig;
  products: ReturnType<typeof useBrandPageProducts>;
  onPage: (page: number) => void;
  actions?: ReactNode;
  preview?: 'desktop' | 'mobile';
  selectedPin?: number;
  lookProducts?: ProductCard[];
  previewSlots?: { index: number; node: ReactNode }[];
  selectedID?: string;
}) {
  const narrow = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const blocks = (preview ? preview === 'mobile' : narrow) ? phoneBlocks(config) : config.blocks;
  const sections: (BrandPageBlock | { node: ReactNode })[] =
    preview && previewSlots ? [...blocks] : blocks;
  if (preview && previewSlots) {
    for (const slot of previewSlots) sections.splice(slot.index, 0, slot);
  }
  const palette = brandPalette(config.appearance);
  const style = {
    '--brand-background': `rgb(${palette.background.join(' ')})`,
    '--brand-text': `rgb(${palette.text.join(' ')})`,
    '--brand-accent': `rgb(${palette.accent.join(' ')})`,
  } as CSSProperties;
  function editorialSection(block: BrandPageBlock, child: ReactNode) {
    const settings = block.section_style;
    if (!settings) return child;
    return (
      <div
        key={block.id}
        className="brand-section-art"
        data-section-width={settings.width}
        data-section-gutter={settings.gutter}
        style={brandSectionStyle(settings, config)}
      >
        {child}
      </div>
    );
  }
  return (
    <div
      className="brand-page-content"
      data-surface={config.surface}
      style={style}
      {...typographyAttributes(config.typography)}
    >
      {actions}
      {config.schema_version >= 4 && (
        <div className="brand-page-return">
          <div className="container">
            <Link className="text-link" to="/brands">
              <Icon name="back" size={16} /> Все бренды
            </Link>
            {!blocks.some((block) => block.type === 'hero') && (
              <h1 className="sr-only">{brand.name}</h1>
            )}
          </div>
        </div>
      )}
      {sections.map((block, position) => {
        if (!('type' in block)) return block.node;
        // Alternating layouts count only saved block positions.
        const index = preview && previewSlots ? blocks.indexOf(block) : position;
        const tokens = resolveBlockStyle(config, block);
        const attributes = {
          'data-block-surface': block.surface ?? inheritedSurface(block, config.surface),
          ...compositionAttributes(block, preview ? selectedID : undefined, tokens),
          ...((tokens.button || tokens.mobileButton) && {
            style: storefrontButtonColors(block, config, palette),
          }),
        };
        switch (block.type) {
          case 'campaign-video':
            return (
              block.video && (
                <CampaignPlayer
                  key={block.id + '-' + block.video.clip}
                  id={block.id}
                  value={block.video}
                  selected={selectedID === block.id}
                  preview={!!preview}
                />
              )
            );
          case 'shop-look':
            return (
              block.look && (
                <ShopLookView
                  surface={block.surface}
                  key={block.id}
                  id={block.id}
                  look={block.look}
                  brandID={brand.id}
                  preview={!!preview}
                  products={lookProducts}
                  selectedPin={selectedPin}
                  selected={selectedID === block.id}
                />
              )
            );
          case 'custom-section':
            return (
              block.custom && (
                <CustomSectionView
                  surface={block.surface}
                  key={block.id}
                  id={block.id}
                  value={block.custom}
                  brandID={brand.id}
                  preview={preview}
                  selected={block.id === selectedID}
                />
              )
            );
          case 'collection':
            return (
              <ProductSelection
                key={block.id}
                brandID={brand.id}
                block={block}
                attributes={attributes}
                preview={!!preview}
              />
            );
          case 'hero': {
            if (block.campaign) {
              return (
                <CampaignHero
                  key={block.id}
                  brand={brand}
                  block={block}
                  campaign={block.campaign}
                  identity={config.logo}
                  button={config.style?.button}
                  buttonColors={storefrontButtonColors(block, config, palette)}
                  preview={preview}
                  attributes={attributes}
                />
              );
            }
            const banner = mediaURL(brand.banner_url);
            return (
              <section
                key={block.id}
                {...attributes}
                data-size={block.content.size || undefined}
                className={`brand-hero brand-hero--${block.layout}${banner ? ' brand-hero--image' : ' brand-hero--empty'}`}
              >
                {banner && (
                  <HeroMedia
                    key={banner}
                    className="brand-hero__banner"
                    src={banner}
                    alt=""
                    authenticated={!!preview}
                  />
                )}
                <div className="container">
                  <Link className="text-link" to="/brands">
                    <Icon name="back" size={16} /> Все бренды
                  </Link>
                  <h1>{brand.name}</h1>
                  {preview && !banner && <p>Добавьте баннер в настройках бренда.</p>}
                </div>
              </section>
            );
          }
          case 'story':
            return editorialSection(
              block,
              <BrandStory
                key={block.id}
                brand={brand}
                block={block}
                preview={!!preview}
                attributes={attributes}
              />,
            );
          case 'products': {
            const catalog = block.catalog;
            const section = (
              <section
                key={block.id}
                className="section container brand-page-products"
                id={preview ? undefined : 'brand-products'}
                tabIndex={
                  !preview && blocks.some((entry) => entry.campaign?.direction?.cta?.trim())
                    ? -1
                    : undefined
                }
                {...attributes}
              >
                <div className="section-heading">
                  <h2 className={catalog?.heading === 'hidden' ? 'sr-only' : undefined}>
                    {catalog?.heading === 'custom' ? catalog.title || 'Вещи бренда' : 'Вещи бренда'}
                  </h2>
                  <Link className="text-link" to={'/catalog?brand_id=' + brand.id}>
                    Фильтры каталога
                  </Link>
                </div>
                <ProductCollection {...products} preview={!!preview} gallery />
                {!products.loading &&
                  products.data &&
                  (config.schema_version < 4 || products.data.pages > 1) && (
                    <Pagination data={products.data} onPage={onPage} />
                  )}
                {products.errorStatus === 400 && !preview && (
                  <Link className="text-link" to={'/brands/' + brand.slug}>
                    К первой странице <Icon name="arrow" />
                  </Link>
                )}
              </section>
            );
            return catalog ? (
              <div
                key={block.id}
                className="brand-catalog"
                style={brandCatalogStyle(catalog, config)}
                data-card-border={catalog.border || undefined}
                data-card-tint={catalog.card && catalog.card !== 'transparent' ? '' : undefined}
              >
                {section}
              </div>
            ) : (
              section
            );
          }
          case 'contacts':
            return (
              <BrandContacts
                key={block.id}
                brand={brand}
                editing={selectedID !== undefined}
                attributes={attributes}
              />
            );
          default:
            return editorialSection(
              block,
              <EditorialBlock
                key={block.id}
                block={block}
                alternateRight={
                  block.layout === 'alternating' &&
                  blocks.slice(0, index).filter((entry) => entry.layout === 'alternating').length %
                    2 ===
                    1
                }
                preview={!!preview}
                attributes={attributes}
              />,
            );
        }
      })}
    </div>
  );
}

type CompositionAttributes = ReturnType<typeof compositionAttributes>;

function BrandStory({
  brand,
  block,
  preview,
  attributes,
}: {
  brand: Brand;
  block: BrandPageBlock;
  preview: boolean;
  attributes: CompositionAttributes;
}) {
  const photo = block.content.images?.[0];
  const visual =
    block.layout !== 'text' && photo ? <EditorialPhoto image={photo} preview={preview} /> : null;
  const description = brand.description.trim();
  if (!description && !preview) return null;
  const reversed = block.layout.endsWith('-reversed');
  const split = block.layout.startsWith('split') || block.layout.startsWith('editorial');
  return (
    <section className="brand-page-editorial brand-story-section" {...attributes}>
      <div className="container">
        <CompositionPair
          visual={description ? visual : null}
          copy={
            <>
              <h2>О бренде</h2>
              <p>{description || 'Добавьте описание в настройках бренда.'}</p>
              {preview && description && !visual && block.layout !== 'text' && (
                <p className="brand-story-section__hint">Выберите фотографию для истории.</p>
              )}
            </>
          }
          flow={split ? (reversed ? 'visual-right' : 'visual-left') : 'visual-first'}
          columns={block.layout.startsWith('editorial') ? 'narrow-photo' : 'equal'}
        />
      </div>
    </section>
  );
}

function BrandContacts({
  brand,
  editing,
  attributes,
}: {
  brand: Brand;
  editing: boolean;
  attributes: CompositionAttributes;
}) {
  const website = mediaURL(brand.contacts.website_url);
  const telegram = mediaURL(brand.contacts.telegram_url);
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(brand.contacts.email) ? brand.contacts.email : '';
  if (!website && !telegram && !email) {
    return editing ? (
      <section className="container composition-empty" {...attributes}>
        Добавьте контакты в настройках бренда.
      </section>
    ) : null;
  }
  return (
    <section className="brand-page-editorial" {...attributes}>
      <div className="container brand-page-contacts">
        <h2>Контакты</h2>
        <div className="brand-contacts">
          {website && (
            <a href={website} target="_blank" rel="noopener noreferrer">
              Сайт бренда
            </a>
          )}
          {telegram && (
            <a href={telegram} target="_blank" rel="noopener noreferrer">
              Telegram
            </a>
          )}
          {email && <a href={'mailto:' + email}>Написать бренду</a>}
        </div>
      </div>
    </section>
  );
}
