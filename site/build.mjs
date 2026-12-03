import { readFileSync, mkdirSync, writeFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderFleetCounts, renderMergedCounts } from './fleet-counts.mjs';
import { renderEpics, renderNeedsBlocker, renderBlockers, validEpicDetails, renderOrder } from './epics.mjs';
import { renderCharts } from './charts.mjs';
import { staleBadge } from './stale.mjs';
import { renderPeopleCounts } from './people-at-work.mjs';
import { readPeopleCounts, readFleetCounts, readCostFile, readFleetInflight } from './counts-files.mjs';
import { renderFleetInflight } from './fleet-inflight.mjs';
import { renderCostTile } from './cost.mjs';
import { digest, stamped, heroIntro, clock } from './live-public.mjs';
import { MAX_AGE, inputBadge, inputTimes } from './freshness.mjs';
import { renderFollowups } from './followups.mjs';
import { renderNeedsYou, renderInFlight, renderLanded } from './active-work.mjs';

// --require-data (the Pages build): refuse to publish the unavailable page, so the last good page stays live.
const args = process.argv.slice(2), requireData = args.includes('--require-data');
const [data = 'data/roadmap.json', out = '_site', fleet = 'data/fleet-counts.json', people = 'data/people-at-work.json', cost = 'data/cost.json', inflight = 'data/fleet-inflight.json'] = args.filter((arg) => arg !== '--require-data');
let value, reason = '';
try {
  value = JSON.parse(readFileSync(data, 'utf8'));
  const age = Date.now() - Date.parse(value?.updatedAt);
  if (typeof value?.error === 'string') reason = value.error || 'Repository read failed.';
  else if (typeof value?.unavailable === 'string') reason = value.unavailable || 'Repository data is unavailable.';
  else if (typeof value?.updatedAt !== 'string' || !Number.isFinite(age) || age < -60000 || age > MAX_AGE)
    reason = 'Data artifact is missing a valid update time or is out of date.';
  else if (!Array.isArray(value.epics) || !value.stats || typeof value.stats !== 'object' || Array.isArray(value.stats) ||
    value.epics.some((epic) => !epic || typeof epic.title !== 'string' ||
      ![epic.number, epic.closed, epic.open].every((n) => Number.isSafeInteger(n) && n >= 0) || !validEpicDetails(epic)))
    reason = 'Data artifact has invalid epic or statistics fields.';
} catch (error) {
  if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  reason = error.code === 'ENOENT' ? 'Data artifact is missing.' : 'Data artifact is invalid JSON.';
}
if (reason) console.error(`Data unavailable: ${reason}`);
if (reason && requireData) {
  console.error('Refusing to publish the unavailable page (--require-data): the last good page stays.');
  process.exit(1);
}
const escape = (text) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const timestamp = typeof value?.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt)) ? value.updatedAt : new Date().toISOString();
const updated = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
}).format(new Date(timestamp)) + ' PT';
const count = (n) => {
  if (Number.isSafeInteger(n) && n >= 0) return n;
  console.error('Data unavailable: a repository statistic is missing or invalid.');
  return 'Data unavailable';
};
const stats = value?.stats?.['danswett/agent-bridge'], issues = stats?.issues?.counts;
const fleetCounts = readFleetCounts(fleet);
const peopleCounts = readPeopleCounts(people), costCounts = readCostFile(cost);
const inflightCounts = readFleetInflight(inflight);
const inputs = inputTimes(reason ? null : value, fleetCounts, peopleCounts, costCounts);
const glyph = (body) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const warn = glyph('<path d="M10 3l7.5 13h-15zM10 8.5v3.5M10 14.5v.01"/>');
const mark = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 8L13 8C10.791 8 9 9.791 9 12L6 12C6 8.134 9.134 5 13 5L21 5ZM3 16L11 16C13.209 16 15 14.209 15 12L18 12C18 15.866 14.866 19 11 19L3 19Z" fill="currentColor"/></svg>';
const percent = (done, total) => total ? Math.round(done / total * 100) : 0;
const bar = (done, total, label) => `<div class="bar" role="progressbar" aria-label="${escape(label)}" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}" aria-valuetext="${done} of ${total} slices done"><i style="--p:${percent(done, total)}%"></i></div>`;
const epics = reason ? [] : value.epics.filter((e) => !e.repository || e.repository === 'danswett/agent-bridge');
const done = epics.reduce((n, e) => n + e.closed, 0), total = epics.reduce((n, e) => n + e.closed + e.open, 0);
const tile = (title, body, at = timestamp) => `<div class="card"><h2>${title}</h2>${at === false ? '' : inputBadge(at)}${body}</div>`;
const epicsHtml = renderEpics(epics, escape);
const number = (n) => { const result = count(n); return `<div class="${typeof result === 'number' ? 'stat num' : 'none'}">${result}</div>`; };
const mergedTile = () => `<div data-live-merged data-total="${count(stats?.prsMergedTotal)}" data-recent="${count(stats?.merges?.last_24_hours)}" data-generated-at="${escape(timestamp)}">${renderMergedCounts(stats?.prsMergedTotal, stats?.merges?.last_24_hours, fleetCounts, timestamp)}</div>`;
const peopleTile = () => `<div data-live-counts="people">${renderPeopleCounts(peopleCounts)}</div>`;
const time = `<time datetime="${escape(timestamp)}">${escape(updated)}</time>`, stale = Date.now() - Date.parse(timestamp) > MAX_AGE;
const stamp = `<span class="stamp${reason ? ' stale' : ''}">${reason ? warn : clock}<span>${stale ? 'Out of date. Last update ' : reason ? 'Data unavailable. ' : 'Updated '}${time}</span></span>`;
const content = reason
  ? `<section class="hero"><h1>Data unavailable</h1><p class="lede">The roadmap could not read its data at ${time}. It tries again every few minutes. Nothing is lost.</p>${stale ? `<p class="lede">The last good update was at ${time}.</p>` : ''}</section>`
  : `<section class="hero">${heroIntro}
<div class="hero-bar">${total ? `<div class="row"><span class="big num">${percent(done, total)}%</span><span class="lbl">${done} of ${total} planned slices done across ${epics.length} epics</span></div>${bar(done, total, 'All epics')}` : '<p class="none">No slices planned</p>'}</div></section>
<div class="grid tiles" aria-label="Totals">${tile('Commits', number(stats?.commits?.total) + staleBadge(stats?.commits) + '<div class="sub">on main, all time</div>', stats?.commits?.stale_since !== undefined ? false : inputs.commits)}
${tile('Pull requests merged', mergedTile() + staleBadge(stats?.merges, stats?.pull_requests), stats?.merges?.stale_since !== undefined || stats?.pull_requests?.stale_since !== undefined ? false : inputs.merges)}
${tile('Issues resolved', `<div class="stat num">${count(issues?.resolved)}<small>of ${count(issues?.total)}</small></div><div class="sub">All issues, not planned completion</div>`)}
${tile('Follow-up debt', renderFollowups(stats?.followups), stats?.followups ? timestamp : false)}
${tile('People at work', peopleTile(), false)}</div><div class="grid" data-cost-generated-at="${escape(costCounts?.generatedAt ?? '')}">${renderCostTile(costCounts)}</div>${stamped(renderCharts(stats, timestamp), renderCharts(stats))}
<section class="grid" aria-labelledby="h-ep"><h2 id="h-ep">Epics</h2>${inputBadge(inputs.epics)}${renderOrder(value.order)}${stamped(renderNeedsYou(value.activeWork, epics))}<ul class="epics" data-sum="${digest(epicsHtml)}">${epicsHtml}</ul></section>
${stamped(renderInFlight(value.activeWork, epics))}${stamped(renderLanded(value.activeWork, epics))}${stamped(renderBlockers(epics, escape))}${stamped(renderNeedsBlocker(epics, escape))}`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'freshness.json'), JSON.stringify({ schema: 1, inputs }));
for (const asset of ['tokens.css', 'style.css', 'blockers.css', 'fonts', 'freshness.mjs', 'people-freshness.mjs', 'live-counts.mjs', 'people-at-work.mjs', 'fleet-counts.mjs']) cpSync(fileURLToPath(new URL(asset, import.meta.url)), join(out, asset), { recursive: true });
writeFileSync(join(out, 'CNAME'), 'roadmap.slipgates.com\n');
for (const asset of ['live-public.mjs', 'epics.mjs', 'charts.mjs', 'cost.mjs', 'stale.mjs', 'followups.mjs', 'active-work.mjs', 'fleet-inflight.mjs'])
  cpSync(fileURLToPath(new URL(asset, import.meta.url)), join(out, asset));
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; connect-src https://raw.githubusercontent.com/danswett/slipgates-roadmap/fleet-counts/ https://raw.githubusercontent.com/danswett/slipgates-roadmap/live-data/; style-src 'self' 'unsafe-inline'; font-src 'self'; base-uri 'none'; form-action 'none'">
<title>Slipgates roadmap</title><meta name="color-scheme" content="light dark"><link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="blockers.css">
</head><body><div class="wrap"><header class="top"><a class="lockup" href="./">${mark}<span>Slipgates</span><span class="sep" aria-hidden="true">/</span><span>Roadmap</span></a>${stamp}</header><main>
${content}<div data-live-counts="fleet">${renderFleetCounts(fleetCounts)}</div><div class="grid" data-live-counts="inflight" data-inflight-generated-at="${escape(inflightCounts?.generatedAt ?? '')}">${renderFleetInflight(inflightCounts)}</div>
</main><footer><span>Public data from github.com/danswett/agent-bridge; private slipgates-fleet epics are not included.</span><span>No cookies or trackers. Counts read from public GitHub.</span></footer></div><script type="module" src="live-counts.mjs"></script></body></html>
`);
