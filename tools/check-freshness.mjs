import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { staleInputs } from '../site/freshness.mjs';

const TITLE = 'Roadmap data stale';
export async function monitor(request, gh, repo, now = Date.now()) {
  let manifest;
  try {
    const response = await request('https://roadmap.slipgates.com/freshness.json',
      { signal: AbortSignal.timeout(20000), cache: 'no-store' });
    if (!response.ok) throw new Error('Published freshness manifest unavailable');
    const text = await response.text();
    if (text.length > 16384) throw new Error('Published freshness manifest too large');
    manifest = JSON.parse(text);
  } catch {
    console.error('Published freshness manifest unavailable or invalid.');
  }
  const stale = staleInputs(manifest, now);
  const issues = gh(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=all&per_page=100`]).flat();
  const issue = issues.filter(i => !i.pull_request && i.title === TITLE).sort((a, b) => a.number - b.number)[0];
  if (stale.length) {
    const body = `Published inputs older than 45 minutes, missing, or invalid: ${stale.join(', ')}.\n\n` +
      'Public statistics refresh in scheduled Pages Actions; people, private fleet counts and legacy cost need the fleet producer. ' +
      'SRE: check the producer watchdog and roster credential. No credentials belong in this issue.\n\n' +
      'https://roadmap.slipgates.com';
    const payload = { title: TITLE, body, state: 'open' };
    if (!issue || issue.state !== 'open' || issue.body !== body)
      gh(['api', '--method', issue ? 'PATCH' : 'POST',
        `repos/${repo}/issues${issue ? `/${issue.number}` : ''}`, '--input', '-'], payload);
    console.error(`Stale published inputs: ${stale.join(', ')}`);
    return 1;
  }
  if (issue?.state === 'open')
    gh(['api', '--method', 'PATCH', `repos/${repo}/issues/${issue.number}`, '--input', '-'], { state: 'closed' });
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gh = (args, body) => {
    const result = spawnSync('gh', args, { encoding: 'utf8', input: body && JSON.stringify(body) });
    if (result.error || result.status !== 0) throw new Error('Freshness issue API failed');
    return JSON.parse(result.stdout);
  };
  process.exitCode = await monitor(fetch, gh, process.env.GITHUB_REPOSITORY);
}
