// Offline checks for release policy. Never contacts GitHub or the deployment host.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check } from './check-volta.mjs';

const env = { GITHUB_REPOSITORY: 'vanishhhhh/SREZ', GITHUB_SHA: 'a'.repeat(40),
  GITHUB_RUN_ID: '123', SREZ_REVIEWER_ID: '42', GH_TOKEN: 'synthetic' };
const review = { state: 'approved', environments: [{name:'production'}], user: {id:42} };
function api(reviews, sha = env.GITHUB_SHA) {
  return async url => {
    const prefix = 'https://api.github.com/repos/vanishhhhh/SREZ';
    const routes = {
      [prefix+'/actions/runs/123/approvals']: reviews,
      [prefix+'/git/ref/heads/main']: {object:{sha}},
    };
    assert.ok(Object.hasOwn(routes,url));
    return {ok:true, json:async()=>routes[url]};
  };
}
await check('main', env, api([]));
await check('approval', env, api([review]));
for (const reviews of [[],[review,review],[{...review,state:'rejected'}],
  [{...review,user:{id:99}}],[{...review,environments:[{name:'test'}]}]]) {
  await assert.rejects(check('approval',env,api(reviews)),/production approval/);
}
await assert.rejects(check('approval',{...env,SREZ_REVIEWER_ID:''},api([review])),/numeric/);
await assert.rejects(check('approval',env,api([review],'b'.repeat(40))),/superseded/);
await assert.rejects(check('main',env,api([],'b'.repeat(40))),/superseded/);
await assert.rejects(check('approval',env,async()=>({ok:false,status:403})),/HTTP 403/);
const workflow = readFileSync('.github/workflows/volta.yml','utf8').replaceAll('\r','');
for (const guard of ["workflow_run.event == 'push'", "workflow_run.conclusion == 'success'",
  "workflow_run.head_sha == github.sha", "workflow_run.path == '.github/workflows/ci.yml'",
  'branches: [main]', "vars.SREZ_TEST_ENABLED == 'true'", 'environment: production',
  'needs: [build, test, approval]', 'node scripts/check-volta.mjs approval']) {
  assert.ok(workflow.includes(guard),guard);
}
assert.equal(workflow.match(/release\.mjs build/g)?.length,1);
const promote = workflow.split('\n  promote:\n')[1];
assert.match(promote,/sudo -n -- \/usr\/local\/sbin\/srez-promote "\$GITHUB_SHA"/);
assert.doesNotMatch(promote,/uses:|secrets\.|docker|checkout|node scripts/);
console.log('PASS: Volta workflow, SHA, review, API failure and promotion checks');
