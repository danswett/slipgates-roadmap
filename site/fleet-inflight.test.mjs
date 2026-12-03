import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateFleetInflight, renderFleetInflight } from './fleet-inflight.mjs';
import { readFleetInflight } from './counts-files.mjs';
import { refreshLiveCounts, expireInflight } from './live-counts.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const sample = (now = Date.now()) => ({ schema: 1, generatedAt: new Date(now).toISOString(),
  open: 8, draft: 1, conflict: 1, ciRed: 1, ciRunning: 2, inReview: 2, armed: 1, stalled: 3 });
test('private in-flight exact schema, totals and inclusive clock limits', t => {
  const logs = []; t.mock.method(console, 'error', line => logs.push(line));
  const now = Date.now(), good = sample(now);
  assert.equal(validateFleetInflight(good, now), good);
  for (const delta of [-60000, 7200000]) assert.ok(validateFleetInflight(sample(now - delta), now));
  for (const v of [undefined, [], {}, { ...good, title: 'PRIVATE' }, { ...good, schema: 2 },
    ...['open', 'draft', 'conflict', 'ciRed', 'ciRunning', 'inReview', 'armed', 'stalled'].flatMap(k =>
      [-1, 100001, 1.5, '1', null].map(n => ({ ...good, [k]: n }))),
    { ...good, open: 9 }, { ...good, draft: 9 }, { ...good, stalled: 9 },
    ...[-60001, 7200001].map(delta => sample(now - delta)),
    ...['2026-02-30T00:00:00Z', '2026-12-03T00:00:00-08:00', '<script>'].map(generatedAt => ({ ...good, generatedAt }))])
    assert.equal(validateFleetInflight(v, now), undefined);
  assert.ok(logs.every(line => line === 'Private fleet work: counts unavailable.'));
  assert.match(renderFleetInflight(), /Private fleet work: counts unavailable/);
  assert.match(renderFleetInflight(good), /Private slipgates-fleet work \(counts only\).*8 open.*1 draft.*3 stalled.* PT/s);
  const dir = mkdtempSync(join(tmpdir(), 'roadmap-inflight-'));
  try {
    const file = join(dir, 'counts.json'); assert.equal(readFleetInflight(file), undefined);
    writeFileSync(file, JSON.stringify(good)); assert.deepEqual(readFleetInflight(file), good);
    writeFileSync(file, JSON.stringify({ ...good, privateName: 'PRIVATE' })); assert.equal(readFleetInflight(file), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('bounded anonymous fourth-file read is panel-local, never retained on failure and expires on the clock', async t => {
  t.mock.method(console, 'error', () => {});
  const now = Date.now(), good = sample(now), target = { innerHTML: '', dataset: {} }, calls = [];
  const root = { querySelector: s => s === '[data-live-counts="inflight"]' ? target : null, querySelectorAll: () => [] };
  const read = async (url, options) => {
    calls.push(url); assert.match(url, /\/fleet-counts\/fleet-inflight.json\?t=\d+$/);
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store'); assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.headers, undefined); assert.ok(options.signal instanceof AbortSignal);
    return new Response(JSON.stringify(good).padEnd(65536));
  };
  await refreshLiveCounts(root, read); assert.equal(calls.length, 1);
  assert.equal(target.dataset.liveState, 'ready'); assert.match(target.innerHTML, /8 open/);
  expireInflight(root, now + 7200000); assert.match(target.innerHTML, /8 open/);
  expireInflight(root, now + 7200001); assert.match(target.innerHTML, /counts unavailable/);
  for (const bad of [() => { throw new Error('PRIVATE'); },
    () => new Response(JSON.stringify({ ...good, node: 'PRIVATE' })),
    () => new Response(JSON.stringify(good).padEnd(65537)), () => new Response('{}', { status: 404 })]) {
    await refreshLiveCounts(root, read);
    await refreshLiveCounts(root, bad, true);
    assert.equal(target.dataset.liveState, 'unavailable'); assert.match(target.innerHTML, /counts unavailable/);
    assert.doesNotMatch(target.innerHTML, /8 open|PRIVATE|stale-badge/);
  }
});
