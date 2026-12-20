// Offline test: real Compose parsing, simulated Git/Buildx, no pulls, pushes or containers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, verify, fingerprint } from './release.mjs';

const dir = mkdtempSync(join(tmpdir(), 'srez-release-test-'));
const sha = 'a'.repeat(40);
const prefix = 'registry.example.test/srez';
const manifest = join(dir,'release.json');
const read = p => readFileSync(p,'utf8');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/^(?:DOCKER_|COMPOSE_|SREZ_|ELASTIC_|POSTGRES_)/i.test(k)));
try {
  const calls = [];
  function fakeBuild(exe,args) {
    if (exe === 'git') return args[0] === 'status' ? '' : sha;
    assert.equal(exe, 'docker');
    assert.deepEqual(args.slice(0,3),['buildx','build','--push']);
    calls.push(args.at(-1));
    const service = calls.length === 1 ? 'app' : 'frontend';
    assert.equal(args[args.indexOf('--tag')+1],prefix+'/'+service+':'+sha);
    writeFileSync(args[args.indexOf('--metadata-file')+1],JSON.stringify({
      'containerimage.digest':'sha256:'+String(calls.length).repeat(64),
    }));
  }
  const id = build(prefix,sha,manifest,fakeBuild);
  assert.deepEqual(calls,['.','./frontend']);
  assert.throws(()=>build(prefix,sha,manifest,fakeBuild),/already exists/);
  const bytes = read(manifest);
  const refs = verify(bytes,prefix,sha,id);
  assert.throws(()=>verify(bytes,prefix,'b'.repeat(40),id));
  assert.throws(()=>verify(bytes,prefix+'2',sha,id));
  assert.throws(()=>verify(bytes+' ',prefix,sha,id));
  const tag = bytes.replace(/sha256:[0-9]+/,'latest');
  assert.throws(()=>verify(tag,prefix,sha,fingerprint(tag)));
  function compose(stage, config, release) {
    const path = join(dir,stage+'.env');
    writeFileSync(path, config);
    return JSON.parse(execFileSync('docker',['compose','--env-file',path,'-f','compose.'+stage+'.yaml',
      '-f','compose.release.yaml','config','--format','json'],
      {env:{...env,...release},encoding:'utf8',stdio:'pipe'}));
  }
  const required = new Set([...read('compose.prod.yaml').matchAll(/\$\{(\w+):\?/g)].map(m=>m[1]));
  const prodEnv = [...required].map(k=> k+'='+(k.endsWith('_CPUS')?'1':k.endsWith('_MEMORY')?'512m':
    k.endsWith('_DIR')?'/tmp/srez-fake':k.endsWith('_SUBNET')?'10.33.0.0/24':
    k.endsWith('_IP')?'10.33.0.2':'synthetic-prod')).join('\n');
  const testEnv = read('config/release-test.env.example').replace(/=\r?$/gm,'=synthetic-test');
  assert.throws(()=>compose('test',testEnv,{}));
  const test = compose('test',testEnv,refs);
  const prod = compose('prod',prodEnv,refs);
  execFileSync(process.execPath,['scripts/deploy-test.mjs',prefix,sha,manifest,id,join(dir,'test.env'),'check'],{env});
  assert.equal(test.name,'srez-test');
  assert.equal(prod.name,'srez-prod');
  for(const stack of [test,prod]){
    assert.equal(stack.services.app.image,refs.SREZ_RELEASE_APP);
    assert.equal(stack.services.frontend.image,refs.SREZ_RELEASE_FRONTEND);
    for(const service of Object.values(stack.services)){
      assert.ok(!('build' in service));
      for(const port of service.ports??[]) assert.equal(port.host_ip,'127.0.0.1');
    }
    assert.equal(stack.services.app.environment.SREZ_PAYMENTS_MODE,'test');
  }
  // Release TEST supports the two independent video flags and sandbox checkout.
  const video = ['SREZ_BRAND_CAMPAIGN_VIDEO_WRITES', 'SREZ_BRAND_PAGE_VIDEO_WRITES'];
  const promo = 'SREZ_PROMOCODE_SANDBOX_CHECKOUT';
  for (const key of [...video, promo]) {
    assert.equal(test.services.app.environment[key], 'false');
    const changed = compose('test', testEnv.replace(key + '=false', key + '=true'), refs);
    for (const other of [...video, promo]) {
      assert.equal(changed.services.app.environment[other], key === other ? 'true' : 'false');
    }
  }
  const features = [...video, promo, 'SREZ_ADDRESS_SUGGESTIONS_ENABLED',
    'SREZ_BRAND_PAGE_LOOK_WRITES', 'SREZ_BRAND_PAGE_COLLECTION_WRITES',
    'SREZ_BRAND_PAGE_CUSTOM_SECTION_WRITES'];
  const disabled = compose('prod', prodEnv + '\n' + features.map(k => k + '=false').join('\n') +
    '\nSREZ_CRM_PILOT_BRANDS=14,25\n', refs).services.app.environment;
  for (const key of features) {
    assert.equal(prod.services.app.environment[key], 'true', key);
    assert.equal(disabled[key], 'false', key);
  }
  assert.equal(prod.services.app.environment.SREZ_CRM_PILOT_BRANDS, 'all');
  assert.equal(disabled.SREZ_CRM_PILOT_BRANDS, '14,25');
  assert.equal(prod.services.app.environment.SREZ_BITRIX24_ENABLED, 'false');
  assert.equal(prod.services.app.environment.SREZ_PAYMENTS_ENABLED, 'false');
  assert.equal(prod.services.app.environment.SREZ_DADATA_API_KEY, '');
  const demo = prodEnv + '\nSREZ_DEMO_MODE=true\n';
  assert.equal(compose('prod', demo, refs).services.app.environment[promo], 'true');
  assert.equal(compose('prod', demo + promo + '=false', refs).services.app.environment[promo], 'false');
  assert.ok(!prod.services.mailpit);
  assert.ok(test.services.mailpit);
  assert.equal(test.services.app.environment.SREZ_SMTP_HOST,'mailpit');
  assert.equal(test.services.db.environment.POSTGRES_DB,'srez_payments_sandbox');
  assert.equal(test.services.frontend.environment.SREZ_INDEXING_ENABLED,'false');
  assert.equal(test.services.app.environment.SREZ_CRM_ENABLED,'false');
  assert.ok(!JSON.stringify(test).includes('synthetic-prod'));
  for(const service of ['db','elasticsearch','seaweedfs']){
    const svc=test.services[service];
    assert.ok(!svc.ports?.length);
    assert.equal(svc.volumes[0].type,'volume');
    assert.ok(test.volumes[svc.volumes[0].source].name.startsWith('srez-test_'));
    assert.equal(prod.services[service].volumes[0].type,'bind');
  }
  console.log('PASS: two simulated builds, manifest checks, identical digests, no runtime builds, isolated TEST');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
