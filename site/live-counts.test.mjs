import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshLiveCounts } from './live-counts.mjs';

const source = 'https://raw.githubusercontent.com/danswett/slipgates-roadmap/fleet-counts/';
const people = () => ({ schema: 1, generatedAt: new Date().toISOString(), builders: 7, reviewers: 4 });
const fleet = () => ({ schema: 1, generatedAt: new Date().toISOString(), issuesOpen: 4,
  issuesResolved: 9, commits: 12345, prsMerged24h: 0, prsMerged14d: 0, prsMergedTotal: 99,
  ...Object.fromEntries(['Hour', 'Day'].flatMap((unit) => Array.from({ length: unit === 'Hour' ? 24 : 14 },
    (_, i) => [`merge${unit}${String(i).padStart(2, '0')}`, 0]))) });
const cost = (units = 3) => {
  const day = new Date().toISOString().slice(0, 10), generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { schema: 1, generatedAt, day, units, merges: 1, unitsPerMerge: units, coordinationSharePct: null, roles: {},
    series: Array.from({ length: 7 }, (_, i) => ({ day: new Date(Date.parse(day) - (6 - i) * 86400000).toISOString().slice(0, 10),
      units, merges: 1, unitsPerMerge: units, coordinationSharePct: null })) };
};
function allTiles() {
  const merged = { dataset: { total: '100', recent: '17', generatedAt: people().generatedAt }, innerHTML: '' };
  const root = page(merged), select = root.querySelector;
  root.targets.cost = { innerHTML: 'LAST_GOOD_VALUE', dataset: {} };
  root.querySelector = selector => selector === '[aria-labelledby="h-cost"]' ? { parentElement: root.targets.cost } : select(selector);
  const values = { people: people(), fleet: fleet(), cost: cost() };
  const read = async url => new Response(JSON.stringify(values[url.includes('/cost.json') ? 'cost' : url.includes('/people-at-work.json') ? 'people' : 'fleet']));
  return { root, merged, values, read };
}
function page(merged) {
  const targets = { people: { innerHTML: 'LAST_GOOD_VALUE', dataset: {} }, fleet: { innerHTML: 'LAST_GOOD_VALUE', dataset: {} } };
  return { targets, querySelector: (selector) => selector === '[data-live-merged]' ? merged : targets[selector.match(/data-live-counts="(people|fleet)"/)?.[1]] ?? null,
    querySelectorAll: () => [] };
}
const request = (input = people()) => async (url) =>
  new Response(new URL(url).pathname.endsWith('people-at-work.json') ? JSON.stringify(input) : JSON.stringify(fleet()));

test('cost polling keeps its recovery target after failure and validates the next public file', async t => {
  t.mock.method(console, 'error', () => {});
  const root = page(), target = { innerHTML: '', dataset: {} }, select = root.querySelector;
  root.querySelector = selector => selector === '[aria-labelledby="h-cost"]' ? { parentElement: target } : select(selector);
  await refreshLiveCounts(root, async () => { throw new Error('blocked'); });
  assert.match(target.innerHTML, /id="h-cost"/);
  const day = new Date().toISOString().slice(0, 10), generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const cost = { schema: 1, generatedAt, day, units: 1, merges: 1, unitsPerMerge: 1, coordinationSharePct: null, roles: {},
    series: Array.from({ length: 7 }, (_, i) => ({ day: new Date(Date.parse(day) - (6 - i) * 86400000).toISOString().slice(0, 10),
      units: 1, merges: 1, unitsPerMerge: 1, coordinationSharePct: null })) };
  await refreshLiveCounts(root, async url => url.includes('/cost.json') ? new Response(JSON.stringify(cost)) : request()(url));
  assert.equal(target.dataset.liveState, 'ready'); assert.equal(target.dataset.costGeneratedAt, generatedAt);
  assert.match(target.innerHTML, /Cost per merge/);
  const copilot = { calls: 9, units: 3, unitsPerMerge: 3, aiCredits: null, aiCreditsPerMerge: null, complete: false,
    vmsReporting: 2, incompleteVms: 1, byRole: { Other: { calls: 9, units: 3, unitsPerMerge: 3, aiCredits: null, aiCreditsPerMerge: null } } };
  const withCopilot = { ...cost, units: 0, unitsPerMerge: 0, copilot, series: cost.series.map((d, i) => i === 6 ? { ...d, units: 0, unitsPerMerge: 0, copilot } : d) };
  await refreshLiveCounts(root, async url => url.includes('/cost.json') ? new Response(JSON.stringify(withCopilot)) : request()(url));
  assert.match(target.innerHTML, />3<small>units per merge today/); assert.match(target.innerHTML, /partial: 2 of 3 VMs reporting/);
});

test('view-time reads use only the two public paths with no credentials or redirects', async () => {
  const root = page(), calls = [];
  await refreshLiveCounts(root, async (url, options) => {
    calls.push(url.split('?')[0]); assert.match(url, /\?t=\d+$/);
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer'); assert.equal(options.cache, 'no-store');
    assert.equal(options.headers, undefined); assert.ok(options.signal instanceof AbortSignal);
    return request()(url);
  });
  assert.deepEqual(calls.sort(), [`${source}fleet-counts.json`, `${source}people-at-work.json`]);
  assert.match(root.targets.people.innerHTML, />7<\/div>.*builders/s);
  assert.match(root.targets.fleet.innerHTML, /Issues open: 4; resolved: 9; commits: 12345/);
  const old = { ...people(), generatedAt: new Date(Date.now() - 7200000).toISOString() };
  await refreshLiveCounts(root, request(old));
  assert.ok(root.targets.people.innerHTML.includes(old.generatedAt), 'old but valid input keeps its honest time');
});

test('fresh fleet data cannot hide the public source age of old HTML', async () => {
  const generatedAt = new Date(Date.now() - 10800000).toISOString();
  const merged = { dataset: { total: '100', recent: '17', generatedAt }, innerHTML: '' };
  await refreshLiveCounts(page(merged), request());
  assert.match(merged.innerHTML, /class="stat num">199<\/div>/);
  assert.ok(merged.innerHTML.includes(`agent-bridge Updated at <time data-people-generated-at datetime="${generatedAt}"`));
  assert.match(merged.innerHTML, /slipgates-fleet Updated at <time/);
  merged.dataset.generatedAt = '';
  await refreshLiveCounts(page(merged), request());
  assert.match(merged.innerHTML, /agent-bridge Update time unavailable/);
});

test('a validated legacy fleet response explains its absent total; zero and positive totals still sum', async () => {
  const value = fleet(); delete value.prsMergedTotal;
  const merged = { dataset: { total: '100', recent: '17', generatedAt: value.generatedAt }, innerHTML: '' };
  const root = page(merged), read = async url => new Response(JSON.stringify(url.includes('/fleet-counts.json') ? value : people()));
  await refreshLiveCounts(root, read);
  assert.match(merged.innerHTML, /class="stat num">100<\/div>/);
  assert.match(merged.innerHTML, /17 in the last 24 h; agent-bridge only; fleet total absent from this public response/);
  for (const total of [0, 99]) {
    value.prsMergedTotal = total;
    await refreshLiveCounts(root, read);
    assert.match(merged.innerHTML, new RegExp(`class="stat num">${100 + total}</div>`));
    assert.match(merged.innerHTML, /17 in the last 24 h/);
    assert.doesNotMatch(merged.innerHTML, /agent-bridge only|fleet total absent/);
  }
});

test('persisted pageshow rereads both public files but an ordinary pageshow does not', async (t) => {
  const root = { ...page(), addEventListener() {} }, listeners = new Map(), calls = [];
  const globals = ['document', 'addEventListener'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => globals.forEach(([key, descriptor]) => descriptor
    ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key)));
  globalThis.document = root;
  globalThis.addEventListener = (name, listener) => listeners.set(name, listener);
  const intervals = [];
  t.mock.method(globalThis, 'setInterval', (callback, delay) => { intervals.push({ callback, delay }); return 0; });
  t.mock.method(globalThis, 'fetch', async (url) => { calls.push(url.split('?')[0]); return request()(url); });
  await import('./live-counts.mjs?persisted-pageshow-test');
  await new Promise(setImmediate);
  assert.ok(Object.values(root.targets).every(target => target.dataset.liveState === 'ready'));
  calls.length = 0;
  await intervals.find(timer => timer.delay === 30000).callback();
  await new Promise(setImmediate);
  assert.equal(calls.length, 2, 'the visible page rereads public aggregates every thirty seconds');
  calls.length = 0;
  listeners.get('pageshow')({ persisted: false });
  assert.deepEqual(calls, []);
  listeners.get('pageshow')({ persisted: true });
  await new Promise(setImmediate);
  assert.deepEqual(calls.sort(), [`${source}fleet-counts.json`, `${source}people-at-work.json`]);
  assert.ok(Object.values(root.targets).every(target => target.dataset.liveState === 'ready'));
});

test('blocked fleet rereads reset baked merged totals to public-only and show fleet unavailable', async (t) => {
  t.mock.method(console, 'error', () => {});
  const generatedAt = new Date(Date.now() - 10800000).toISOString();
  const merged = { dataset: { total: '100', recent: '17', generatedAt }, innerHTML: '' }, root = page(merged);
  await refreshLiveCounts(root, request());
  const baked = merged.innerHTML;
  assert.match(baked, /class="stat num">199<\/div>/);
  const reload = page({ dataset: merged.dataset, innerHTML: baked });
  const target = reload.querySelector('[data-live-merged]');
  await refreshLiveCounts(reload, async url => {
    if (new URL(url).pathname.endsWith('fleet-counts.json')) throw new Error('blocked');
    return request()(url);
  });
  assert.match(target.innerHTML, /class="stat num">100<\/div>/);
  assert.match(target.innerHTML, /17 in the last 24 h; agent-bridge only/);
  assert.doesNotMatch(target.innerHTML, /fleet total absent/);
  assert.ok(target.innerHTML.includes(generatedAt));
  assert.doesNotMatch(target.innerHTML, />199<\/div>|slipgates-fleet Updated at/);
  assert.match(reload.targets.fleet.innerHTML, /unavailable/i);
  assert.equal(reload.targets.fleet.dataset.liveState, 'unavailable');
  assert.match(reload.targets.people.innerHTML, />7<\/div>/);
});

test('invalid, blocked and oversized first reads cannot trust baked markup or leak rejected text', async (t) => {
  const logs = []; t.mock.method(console, 'error', (line) => logs.push(line));
  const marker = 'PRIVATE_VIEW_CANARY', valid = JSON.stringify(people());
  for (const body of ['{', JSON.stringify({ ...people(), privateName: marker }),
    JSON.stringify({ ...people(), builders: marker }), valid.padEnd(65537, ' ')]) {
    const root = page();
    await refreshLiveCounts(root, async (url) => new Response(new URL(url).pathname.endsWith('people-at-work.json') ? body : JSON.stringify(fleet())));
    assert.match(root.targets.people.innerHTML, /Unavailable/);
    assert.doesNotMatch(root.targets.people.innerHTML, /LAST_GOOD_VALUE|PRIVATE_VIEW_CANARY/);
    assert.match(root.targets.fleet.innerHTML, /commits: 12345/);
  }
  const root = page();
  await refreshLiveCounts(root, async () => { throw new Error(marker); });
  for (const target of Object.values(root.targets)) assert.match(target.innerHTML, /unavailable/i);
  assert.ok(!logs.join('').includes(marker));
  await refreshLiveCounts(root, async (url) => new Response(new URL(url).pathname.endsWith('people-at-work.json') ? valid.padEnd(65536, ' ') : JSON.stringify(fleet())));
  assert.match(root.targets.people.innerHTML, />7<\/div>/, 'the 64 KB boundary is inclusive');
});

test('ten-second deadlines abort all first reads and leave unavailable rather than baked markup', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { root } = allTiles(), signals = [], rejects = [];
  const pending = refreshLiveCounts(root, (_url, { signal }) => {
    signals.push(signal);
    return new Promise((_resolve, reject) => {
      rejects.push(reject);
      signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    });
  });
  t.after(async () => { rejects.forEach(reject => reject(new Error('cleanup'))); await pending; });
  for (const target of Object.values(root.targets)) assert.doesNotMatch(target.innerHTML, /LAST_GOOD_VALUE/);
  assert.equal(signals.length, 3);
  t.mock.timers.tick(9999);
  assert.ok(signals.every(signal => !signal.aborted), 'no deadline fires before ten seconds');
  t.mock.timers.tick(1);
  assert.ok(signals.every(signal => signal.aborted), 'all reads abort at ten seconds before awaiting completion');
  await pending;
  for (const target of Object.values(root.targets)) assert.match(target.innerHTML, /unavailable/i);
});

test('a late error cannot overwrite newer ready counts or log an outage', async (t) => {
  const logs = []; t.mock.method(console, 'error', line => logs.push(line));
  const { root, merged, read } = allTiles(), rejects = [];
  const old = refreshLiveCounts(root, () => new Promise((_resolve, reject) => rejects.push(reject)));
  t.after(async () => { rejects.forEach(reject => reject(new Error('cleanup'))); await old; });
  await refreshLiveCounts(root, read);
  const latest = Object.fromEntries(Object.entries(root.targets).map(([kind, target]) => [kind, target.innerHTML]));
  const latestMerged = merged.innerHTML;
  rejects.forEach(reject => reject(new Error('late error')));
  await old;
  for (const [kind, target] of Object.entries(root.targets)) {
    assert.equal(target.innerHTML, latest[kind], `${kind}: a stale catch must preserve the newer HTML`);
    assert.equal(target.dataset.liveState, 'ready');
  }
  assert.equal(merged.innerHTML, latestMerged, 'a stale fleet catch must preserve newer merged totals');
  assert.deepEqual(logs, []);
});

test('starting a newer refresh immediately aborts all previous controllers before any read completes', async (t) => {
  const { root, read } = allTiles(), first = [], second = [], replies = [];
  const deferred = signals => (url, { signal }) => new Promise((resolve, reject) => {
    signals.push(signal);
    replies.push(() => resolve(read(url)));
    signal.addEventListener('abort', () => reject(new Error('superseded')), { once: true });
  });
  const old = refreshLiveCounts(root, deferred(first));
  const current = refreshLiveCounts(root, deferred(second));
  t.after(async () => { replies.forEach(reply => reply()); await Promise.all([old, current]); });
  assert.equal(first.length, 3); assert.equal(second.length, 3);
  assert.ok(first.every(signal => signal.aborted), 'all superseded reads must abort immediately');
  assert.ok(second.every(signal => !signal.aborted), 'the new reads must remain active');
  replies.forEach(reply => reply());
  await Promise.all([old, current]);
  for (const target of Object.values(root.targets)) assert.equal(target.dataset.liveState, 'ready');
});

test('non-ok responses with valid payloads are unavailable without reading their bodies', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { root, merged, read } = allTiles(), bodyReads = [];
  await refreshLiveCounts(root, async url => {
    const response = await read(url);
    return { ok: false, status: 500, get body() { bodyReads.push(url); return response.body; } };
  });
  assert.deepEqual(bodyReads, [], 'HTTP errors must be rejected before accessing a valid body');
  for (const target of Object.values(root.targets)) {
    assert.match(target.innerHTML, /unavailable/i);
    assert.equal(target.dataset.liveState, 'unavailable');
  }
  assert.match(merged.innerHTML, /class="stat num">100<\/div>/);
});

test('a late response from before page resume cannot replace the newer unavailable result', async (t) => {
  t.mock.method(console, 'error', () => {});
  const root = page(), replies = [];
  const old = refreshLiveCounts(root, (url) => new Promise(resolve => replies.push(() => resolve(
    new Response(JSON.stringify(new URL(url).pathname.endsWith('people-at-work.json') ? people() : fleet()))))));
  await refreshLiveCounts(root, async () => { throw new Error('blocked'); });
  replies.forEach(reply => reply()); await old;
  for (const target of Object.values(root.targets)) assert.match(target.innerHTML, /unavailable/i);
});

for (const mode of ['network', 'non-200', 'invalid shape', 'invalid JSON', 'oversized', 'timeout']) {
  test(`good then ${mode} keeps every tile and merged totals Stale until recovery`, async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { root, merged, values, read } = allTiles();
    await refreshLiveCounts(root, read);
    const before = Object.fromEntries(Object.entries(root.targets).map(([kind, target]) => [kind, target.innerHTML]));
    const pending = refreshLiveCounts(root, async (url, { signal }) => {
      if (mode === 'network') throw new Error('PRIVATE_CANARY');
      if (mode === 'timeout') return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }));
      if (mode === 'non-200') return new Response((await read(url)).body, { status: 503 });
      if (mode === 'invalid JSON') return new Response('{');
      if (mode === 'oversized') return new Response(' '.repeat(65537));
      const value = await (await read(url)).json();
      return new Response(JSON.stringify({ ...value, privateName: 'PRIVATE_CANARY' }));
    }, true);
    for (const [kind, target] of Object.entries(root.targets)) assert.equal(target.innerHTML, before[kind], 'pending reads keep the displayed value');
    if (mode === 'timeout') t.mock.timers.tick(10000);
    await pending;
    for (const [kind, target] of Object.entries(root.targets)) {
      assert.equal(target.dataset.liveState, 'stale', kind);
      assert.ok(target.innerHTML.includes(before[kind].includes('</h2>') ? before[kind].split('</h2>')[1] : before[kind]), kind);
      assert.match(target.innerHTML, /class="stale-badge">Stale/);
      assert.ok(target.innerHTML.includes(`data-live-counts-age datetime="${values[kind].generatedAt}"`), kind);
      assert.match(target.innerHTML, /\d+ s ago .* PT/);
      assert.doesNotMatch(target.innerHTML, /PRIVATE_CANARY|LAST_GOOD_VALUE/);
    }
    assert.match(merged.innerHTML, /class="stat num">199<\/div>/);
    assert.match(merged.innerHTML, /class="stale-badge">Stale/);
    await refreshLiveCounts(root, async () => { throw new Error('blocked again'); });
    for (const target of Object.values(root.targets)) assert.equal(target.dataset.liveState, 'stale', 'page resume also retains good values');
    values.people.builders = 8; values.fleet.commits = 54321; values.cost = cost(4);
    await refreshLiveCounts(root, read, true);
    for (const target of [...Object.values(root.targets), merged]) assert.doesNotMatch(target.innerHTML, /stale-badge|data-live-counts-age/);
    for (const target of Object.values(root.targets)) assert.equal(target.dataset.liveState, 'ready');
    assert.match(root.targets.people.innerHTML, />8<\/div>/);
    assert.match(root.targets.fleet.innerHTML, /commits: 54321/);
    assert.match(root.targets.cost.innerHTML, />4<small>units per merge/);
  });
}

test('a failed fleet poll retains its contribution after the public merged subtree is rebuilt', async t => {
  t.mock.method(console, 'error', () => {});
  const { root, values, read } = allTiles(), select = root.querySelector;
  await refreshLiveCounts(root, read);
  const rebuilt = { dataset: { total: '101', recent: '18', generatedAt: people().generatedAt }, innerHTML: '' };
  root.querySelector = selector => selector === '[data-live-merged]' ? rebuilt : select(selector);
  await refreshLiveCounts(root, async url => url.includes('/fleet-counts.json') ? Promise.reject(new Error('blocked')) : read(url), true);
  assert.match(rebuilt.innerHTML, /class="stat num">200<\/div>/);
  assert.match(rebuilt.innerHTML, /class="stale-badge">Stale/);
  assert.ok(rebuilt.innerHTML.includes(`datetime="${values.fleet.generatedAt}"`));
  assert.equal(root.targets.people.dataset.liveState, 'ready');
  assert.equal(root.targets.cost.dataset.liveState, 'ready');
});

test('an already old cost tile keeps one Stale badge after a failed poll', async t => {
  t.mock.method(console, 'error', () => {});
  const { root, values, read } = allTiles();
  values.cost.generatedAt = new Date(Date.now() - 7200000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  await refreshLiveCounts(root, read);
  await refreshLiveCounts(root, async () => { throw new Error('blocked'); }, true);
  assert.equal(root.targets.cost.innerHTML.match(/class="stale-badge"/g)?.length, 1);
  assert.match(root.targets.cost.innerHTML, /2 h ago/);
});

test('a failed first read falls back for every tile and a later valid read recovers', async t => {
  t.mock.method(console, 'error', () => {});
  const { root, merged, read } = allTiles();
  await refreshLiveCounts(root, async () => { throw new Error('blocked'); }, true);
  for (const target of Object.values(root.targets)) {
    assert.equal(target.dataset.liveState, 'unavailable');
    assert.match(target.innerHTML, /unavailable/i);
    assert.doesNotMatch(target.innerHTML, /LAST_GOOD_VALUE|stale-badge|data-live-counts-age/);
  }
  assert.match(merged.innerHTML, /class="stat num">100<\/div>/);
  await refreshLiveCounts(root, read, true);
  for (const target of Object.values(root.targets)) assert.equal(target.dataset.liveState, 'ready');
  assert.match(merged.innerHTML, /class="stat num">199<\/div>/);
});

test('a changed cost subtree returns focus and open state to the replacement summary', async t => {
  t.mock.method(console, 'error', () => {});
  const doc = { activeElement: null }, target = { dataset: {}, ownerDocument: doc, nodes: [],
    querySelectorAll(selector) { return this.nodes.filter(node => selector.split(', ').includes(node.localName)); },
    set innerHTML(html) {
      this.html = html; this.nodes = [...html.matchAll(/<(details|summary)\b/g)].map(([, localName]) => ({ localName, open: false, focus() { doc.activeElement = this; } }));
    }, get innerHTML() { return this.html; } };
  const root = page(), select = root.querySelector;
  root.querySelector = selector => selector === '[aria-labelledby="h-cost"]' ? { parentElement: target } : select(selector);
  const day = new Date().toISOString().slice(0, 10), generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const cost = units => ({ schema: 1, generatedAt, day, units, merges: 1, unitsPerMerge: units, coordinationSharePct: null, roles: {},
    series: Array.from({ length: 7 }, (_, i) => ({ day: new Date(Date.parse(day) - (6 - i) * 86400000).toISOString().slice(0, 10),
      units, merges: 1, unitsPerMerge: units, coordinationSharePct: null })) });
  const read = units => async url => url.includes('/cost.json') ? new Response(JSON.stringify(cost(units))) : request()(url);
  await refreshLiveCounts(root, read(1));
  const before = target.nodes.find(node => node.localName === 'summary');
  assert.ok(before, 'the cost tile has a disclosure summary');
  target.nodes.find(node => node.localName === 'details').open = true; doc.activeElement = before;
  await refreshLiveCounts(root, read(2), true);
  const after = target.nodes.find(node => node.localName === 'summary');
  assert.notEqual(after, before, 'the subtree was replaced');
  assert.equal(doc.activeElement, after, 'the replacement summary has keyboard focus');
  assert.equal(target.nodes.find(node => node.localName === 'details').open, true);
  await refreshLiveCounts(root, async () => { throw new Error('blocked'); }, true);
  assert.equal(doc.activeElement, target.nodes.find(node => node.localName === 'summary'), 'Stale keeps focus');
  assert.equal(target.nodes.find(node => node.localName === 'details').open, true, 'Stale keeps disclosure open');
  await refreshLiveCounts(root, read(3), true);
  assert.equal(doc.activeElement, target.nodes.find(node => node.localName === 'summary'), 'recovery keeps focus');
  assert.equal(target.nodes.find(node => node.localName === 'details').open, true, 'recovery keeps disclosure open');
});