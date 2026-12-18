import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function check(mode, env, request = fetch) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_RUN_ID: run,
    SREZ_REVIEWER_ID: reviewer, GH_TOKEN: token } = env;
  if (!['main', 'approval'].includes(mode) || !token || !/^[0-9a-f]{40}$/.test(sha) ||
      repo !== 'vanishhhhh/SREZ' || !/^[1-9][0-9]*$/.test(run)) {
    throw Error('Invalid release context');
  }
  async function get(path) {
    const response = await request('https://api.github.com/repos/' + repo + path, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error('Cannot verify release: HTTP ' + response.status);
    return response.json();
  }
  if (mode === 'approval') {
    if (!/^[1-9][0-9]*$/.test(reviewer)) throw Error('Missing numeric reviewer ID');
    const reviews = await get('/actions/runs/' + run + '/approvals');
    const prod = reviews.filter(r => r.environments?.some(e => e.name === 'production'));
    if (prod.length !== 1 || prod[0].state !== 'approved' || String(prod[0].user?.id) !== reviewer) {
      throw Error('Missing unambiguous production approval from the configured reviewer');
    }
  }
  const ref = await get('/git/ref/heads/main');
  if (ref.object?.sha !== sha) throw Error('Release superseded by newer main');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await check(process.argv[2], process.env);
}
