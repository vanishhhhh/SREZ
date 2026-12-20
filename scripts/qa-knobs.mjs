// Offline Compose rendering only. No daemon, production env or credentials required.
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const tmp = mkdtempSync(join(tmpdir(), 'srez-knobs-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(SREZ_|COMPOSE_|POSTGRES_|ELASTIC_|DOCKER_)/i.test(key)));
const run = (exe, args, input) => execFileSync(exe, args, {env, input, encoding: 'utf8'});
const read = path => readFileSync(path, 'utf8').replaceAll('\r','');
try {
  const file = (name,data) => {
    const path = join(tmp,name);
    writeFileSync(path,data);
    return path;
  };
  const secrets = read('config/secrets.env.example').replace(/=$/gm,'=synthetic');
  const required = [...new Set([...read('compose.prod.yaml').matchAll(/\$\{(\w+):\?/g)].map(m=>m[1]))];
  const infra = required.filter(k=>!secrets.includes(k+'=')).map(k=>{
    const value = k.endsWith('_CPUS')?'1':k.endsWith('_MEMORY')?'512m':
      k.endsWith('_DIR')?'/tmp/srez-fake':k.endsWith('_SUBNET')?'10.33.0.0/24':
      k.endsWith('_IP')?'10.33.0.2':'synthetic';
    return k+'='+value;
  }).join('\n');
  const layers = [file('infra',infra),file('secrets',secrets)];
  function render(paths) {
    const args = paths.flatMap(path=>['--env-file',path]);
    return JSON.parse(run('docker',['compose',...args,'-f','compose.prod.yaml','config','--format','json'])).services;
  }
  const old = render(layers).app.environment;
  assert.equal(old.SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE,'5');
  assert.equal(old.SREZ_CRM_PILOT_BRANDS,'2,3,4,5,6');
  assert.equal(old.SREZ_VALIDATE_KNOBS,'false');
  const sample = read('config/knobs.env.example');
  const custom = sample.replaceAll('=false','=true').replaceAll('BRANDS=','BRANDS=4,7')
    .replace('MAX_WRITE=3','MAX_WRITE=4').replace('ATTEMPTS=10','ATTEMPTS=11')
    .replace('LIMIT=10','LIMIT=12').replace('LIMIT=50','LIMIT=60');
  for(const input of [sample,custom,custom.replace('MAX_WRITE=4','MAX_WRITE=5')]){
    const normalized = run('go',['run','./cmd/validate-knobs'],input);
    const services = render([...layers,file('validated',normalized)]);
    const expected = input.split('\n').filter(l=>l.startsWith('SREZ_'));
    assert.equal(expected.length,18);
    for(const line of [...expected,'SREZ_VALIDATE_KNOBS=true']){
      const [k,v] = line.split('=');
      assert.equal(services.app.environment[k],v,k);
      for(const [name,svc] of Object.entries(services)){
        if(name!=='app')assert.equal(svc.environment?.[k],undefined,k);
      }
    }
    assert.equal(services.app.environment.PGPASSWORD,'synthetic');
    assert.equal(services.app.environment.ELASTIC_PASSWORD,undefined);
    assert.equal(services.frontend.environment.SREZ_JWT_KEY,undefined);
  }
  console.log('Production defaults and V3, V4, V5 profiles passed (18 settings each)');
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
