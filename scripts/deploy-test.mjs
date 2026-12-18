// For the isolated sreztest account and its own Docker daemon only.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { verify } from './release.mjs';

const [prefix, sha, manifest, checksum, testFile, mode] = process.argv.slice(2);
if (!testFile || !['check','apply'].includes(mode)) {
  throw Error('Expected registry/namespace SHA manifest checksum test.env check|apply');
}
const refs = verify(readFileSync(manifest),prefix,sha,checksum);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(PATH|HOME|USERPROFILE|SYSTEMROOT|PROGRAMFILES|PROGRAMDATA|APPDATA|LOCALAPPDATA|TEMP|TMP|XDG_RUNTIME_DIR|DOCKER_CONFIG|DOCKER_CONTEXT)$/i.test(k)));
Object.assign(env,refs);
const compose = (...args) => execFileSync('docker',[
  'compose','-p','srez-test','--env-file',testFile,
  '-f','compose.test.yaml','-f','compose.release.yaml',...args,
],{env,stdio:'inherit'});
compose('config','--quiet');
if (mode === 'apply') {
  compose('pull','app','frontend');
  compose('up','--no-build','--detach','--wait','--wait-timeout','240');
  for (const [path, status] of [['/api/health',200],['/',200],['/api/products?page=1&limit=1',200],['/api/profile',401]]) {
    const response = await fetch('http://127.0.0.1:5175'+path, {
      signal:AbortSignal.timeout(15000),redirect:'error',
    });
    if (response.status !== status) throw Error('Smoke failed: '+path+' HTTP '+response.status);
    if (path.startsWith('/api/products')) await response.json();
    else await response.body?.cancel();
  }
  console.log('TEST smoke passed',sha,checksum);
}
