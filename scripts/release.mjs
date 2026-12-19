// Run from the repository root. Never give the build or test runner a production context.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const images = ['app', 'frontend'];
const digest = /^sha256:[a-f0-9]{64}$/;
export function fingerprint(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function checkSource(prefix, sha) {
  if (!/^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?(?:\/[a-z0-9][a-z0-9._-]*)+$/.test(prefix) ||
      !/^[a-f0-9]{40}$/.test(sha)) throw Error('Expected registry/namespace and full Git SHA');
}

export function verify(bytes, prefix, sha, expected) {
  checkSource(prefix, sha);
  if (fingerprint(bytes) !== expected) throw Error('Release checksum mismatch');
  const record = JSON.parse(bytes);
  if (record.sha !== sha || record.prefix !== prefix || record.app === record.frontend ||
      images.some(k => typeof record[k] !== 'string' || !digest.test(record[k]))) {
    throw Error('Invalid release identity or digest');
  }
  return {
    SREZ_RELEASE_SHA: sha,
    SREZ_RELEASE_APP: prefix + '/app@' + record.app,
    SREZ_RELEASE_FRONTEND: prefix + '/frontend@' + record.frontend,
  };
}

export function build(prefix, sha, output, run = execFileSync) {
  checkSource(prefix, sha);
  if (existsSync(output)) throw Error('Release file already exists');
  const git = (...args) => run('git', args, {encoding:'utf8'}).trim();
  if (git('rev-parse', 'HEAD') !== sha || git('status', '--porcelain', '--untracked-files=all')) {
    throw Error('Build requires a clean checkout of the requested commit');
  }
  const dir = mkdtempSync(join(tmpdir(), 'srez-release-'));
  const record = {sha, prefix};
  try {
    for (const service of images) {
      const metadata = join(dir, service + '.json');
      run('docker', ['buildx', 'build', '--push', '--metadata-file', metadata,
        '--label', 'org.opencontainers.image.revision=' + sha,
        '--tag', prefix + '/' + service + ':' + sha, service === 'app' ? '.' : './frontend'],
        {stdio:'inherit'});
      record[service] = JSON.parse(readFileSync(metadata, 'utf8'))['containerimage.digest'];
      if (!digest.test(record[service])) throw Error('Missing Buildx digest for ' + service);
    }
    const bytes = JSON.stringify(record, null, 2) + '\n';
    const id = fingerprint(bytes);
    verify(bytes, prefix, sha, id);
    writeFileSync(output, bytes, {flag:'wx'});
    return id;
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, prefix, sha, path, id] = process.argv.slice(2);
  if (action === 'build' && path && !id) {
    console.log(build(prefix, sha, path));
  } else if (action === 'verify' && path && id) {
    const env = verify(readFileSync(path), prefix, sha, id);
    for (const [k,v] of Object.entries(env)) console.log(k + '=' + v);
  } else {
    throw Error('Usage: release.mjs build|verify registry/namespace commit file [approved-checksum]');
  }
}
