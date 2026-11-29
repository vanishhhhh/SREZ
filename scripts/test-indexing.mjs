import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { strict as assert } from 'node:assert';

const suffix = randomBytes(6).toString('hex');
const prefix = `srez-indexing-test-${suffix}`;
const network = `${prefix}-network`;
const image = `${prefix}:local`;
const backend = `${prefix}-backend`;
const frontend = `${prefix}-frontend`;
const nodeImage = 'node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
const created = { network: false, image: false, backend: false, frontend: false };

function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function request(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return {
    status: response.status,
    robots: response.headers.get('x-robots-tag'),
    type: response.headers.get('content-type'),
    csp: response.headers.get('content-security-policy'),
    referrer: response.headers.get('referrer-policy'),
    body: await response.text(),
  };
}

try {
  docker('build', '-t', image, 'frontend');
  created.image = true;
  docker('network', 'create', network);
  created.network = true;
  docker('run', '-d', '--name', backend, '--network', network, '--network-alias', 'app',
    nodeImage, 'node', '-e',
    'require("http").createServer((req,res)=>{res.setHeader("content-type","text/plain");res.end(req.url)}).listen(8080,"0.0.0.0")');
  created.backend = true;
  for (const enabled of ['false', 'true']) {
    docker('run', '-d', '--name', frontend, '--network', network, '-p', '127.0.0.1::8080',
      '-e', `SREZ_INDEXING_ENABLED=${enabled}`, image);
    created.frontend = true;
    const port = docker('port', frontend, '8080/tcp').split(':').at(-1);
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        if ((await request(port, '/')).status === 200) { ready = true; break; }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(ready, true, 'frontend failed to start');
    for (const path of ['/', '/?x=1', '/catalog?size=M', '/brands', '/brands/test', '/products/1', '/media/assets/test/content']) {
      const response = await request(port, path);
      assert.equal(response.robots, enabled === 'true' ? null : 'noindex', `${enabled} ${path}`);
      assert.ok(response.csp, `missing CSP: ${path}`);
    }
    for (const path of ['/account', '/orders', '/cart', '/favorites', '/w/share', '/studio', '/login', '/verify-email', '/reset-password', '/api/health', '/unknown']) {
      const response = await request(port, path);
      assert.equal(response.robots, 'noindex', `${enabled} ${path}`);
      assert.ok(response.csp, `missing CSP: ${path}`);
      assert.equal(response.referrer, 'no-referrer', `missing referrer policy: ${path}`);
    }
    const robots = await request(port, '/robots.txt');
    assert.equal(robots.status, 200);
    assert.match(robots.type, /^text\/plain/);
    assert.match(robots.body, /User-agent: \*\nAllow: \/\n/);
    assert.equal((await request(port, '/sitemap.xml')).status, 404);
    const home = await request(port, '/');
    const head = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
    assert.equal(head.headers.get('x-robots-tag'), enabled === 'true' ? null : 'noindex');
    const script = home.body.match(/src="([^"]+\.js)"/)?.[1];
    assert.ok(script, 'missing bundled script');
    const scriptResponse = await fetch(`http://127.0.0.1:${port}${script}`);
    assert.equal(scriptResponse.headers.get('x-robots-tag'), enabled === 'true' ? null : 'noindex');
    assert.match(scriptResponse.headers.get('cache-control'), /immutable/);
    const cover = docker('exec', frontend, 'sh', '-c',
      'for file in /usr/share/nginx/html/assets/fashion-cover-*.webp; do basename "$file"; break; done');
    const coverResponse = await fetch(`http://127.0.0.1:${port}/assets/${cover}`);
    assert.equal(coverResponse.status, 200);
    assert.equal(coverResponse.headers.get('x-robots-tag'), enabled === 'true' ? null : 'noindex');
    assert.equal(coverResponse.headers.get('cache-control'), 'no-store');
    docker('rm', '-f', frontend);
    created.frontend = false;
  }
  const invalid = spawnSync('docker', ['run', '--rm', '--network', network, '-e',
    'SREZ_INDEXING_ENABLED=invalid', image], { encoding: 'utf8' });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /must be true or false/);
  console.log('Indexing toggle checks passed in both modes.');
} finally {
  if (created.frontend) docker('rm', '-f', frontend);
  if (created.backend) docker('rm', '-f', backend);
  if (created.network) docker('network', 'rm', network);
  if (created.image) docker('image', 'rm', image);
}
