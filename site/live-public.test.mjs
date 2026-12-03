import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validRoadmap, applyRoadmap, updateLiveAge, digest, setupActiveWork, refreshActiveWork } from './live-public.mjs';
import { renderCharts } from './charts.mjs';
import { renderEpics, renderBlockers } from './epics.mjs';
import { refreshLivePublic } from './live-counts.mjs';
import { publishLive } from '../tools/publish-live.mjs';

const value = () => ({ updatedAt: new Date().toISOString(), epics: [], stats: {} });
test('baked active data ages even when no live snapshot has ever arrived', () => {
  const at = '2026-12-03T19:00:00Z', html = [], snapshot = { epics: [], activeWork: { collectedAt: at,
    open: { total: 1, truncated: false, prs: [{ number: 1, title: 'Work', isDraft: false, updatedAt: at,
      ci: null, conflict: false, armed: false, held: false, epics: [], ownerReason: null }] },
    landed: { since: at, total: 0, truncated: false, prs: [] }, ownerIssues: [], ownerTotal: 0, ownerTruncated: false } };
  const next = { dataset: {}, querySelectorAll: () => [] };
  const target = { dataset: { activeSnapshot: JSON.stringify(snapshot) }, querySelectorAll: () => [], replaceWith() {},
    ownerDocument: { activeElement: null, createElement: () => ({ set innerHTML(v) { html.push(v); }, content: { firstElementChild: next } }) } };
  const root = { querySelectorAll: () => [], querySelector: s => ['[data-active-snapshot]', '[data-active-flight]'].includes(s) ? target : null };
  setupActiveWork(root); refreshActiveWork(root, undefined, Date.parse(at) + 10800000);
  assert.ok(html.some(h => h.includes('Stalled') && h.includes('updated 3 h ago')));
});
test('public refresh validates before changing any tile and never uses fetch time as source time', async t => {
  const logs = []; t.mock.method(console, 'error', line => logs.push(line));
  const time = { dateTime: new Date(Date.now() - 120000).toISOString(), textContent: '' };
  const badge = { dataset: { inputGeneratedAt: new Date(Date.now() - 2700001).toISOString() }, hidden: true };
  const root = { querySelector: () => time, querySelectorAll: selector => selector.includes('data-input') ? [badge] : [] };
  updateLiveAge(root); assert.match(time.textContent, /2 min ago .* PT/);
  assert.equal(badge.hidden, false, 'public badges age even when subsequent reads fail');
  const old = time.dateTime;
  for (const bad of [{ ...value(), error: '' }, { ...value(), updatedAt: 'bad' },
    { ...value(), updatedAt: new Date(Date.now() + 120000).toISOString() },
    { ...value(), epics: [{ title: '<script>canary</script>' }] }]) {
    assert.ok(!validRoadmap(bad)); assert.throws(() => applyRoadmap(root, bad));
    await refreshLivePublic(root, async (url, options) => {
      assert.match(url, /\/live-data\/roadmap.json\?t=\d+$/); assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(bad));
    });
    assert.equal(time.dateTime, old);
  }
  assert.ok(logs.every(line => !line.includes('canary')));
});
test('retained aggregate ages advance from the last good source time even without a public header', () => {
  const dateTime = '2026-12-03T03:00:00Z', time = { dateTime, textContent: '' };
  const root = { querySelector: () => null, querySelectorAll: selector => selector === '[data-live-counts-age]' ? [time] : [] };
  updateLiveAge(root, Date.parse(dateTime) + 65000);
  assert.match(time.textContent, /^1 min ago .* PT\)$/);
  updateLiveAge(root, Date.parse(dateTime) + 7200000);
  assert.match(time.textContent, /^2 h ago .* PT\)$/);
  assert.equal(time.dateTime, dateTime);
});
function page() {
  const changed = [], el = (name, extra = {}) => Object.assign({ name, dataset: {}, style: { setProperty() {} }, setAttribute() {},
    querySelector: () => el(), querySelectorAll: () => [], replaceWith() { changed.push(name); },
    ownerDocument: { activeElement: null, createElement: () => ({ content: { firstElementChild: el(name) } }) } }, extra);
  const time = { dateTime: new Date(Date.now() - 120000).toISOString(), textContent: '' };
  const cards = [0, 1, 2, 3, 4].map(() => ({ innerHTML: '', querySelector: () => ({ outerHTML: '<h2>T</h2>' }) }));
  const list = el('epics', { parentElement: el() });
  Object.defineProperty(list, 'innerHTML', { set() { changed.push('epics'); } });
  const parts = { 'header .stamp time': time, '.charts': el('charts'), '.epics': list, '[aria-labelledby="h-bl"]': el('blockers'),
    '[aria-labelledby="h-need"]': null, '[data-roadmap-order]': null, '[data-active-needs]': null, '[data-active-flight]': null, '[data-active-landed]': null, main: el('main', { insertAdjacentHTML() { changed.push('needs'); } }) };
  const root = { querySelector: s => s in parts ? parts[s] : el(s), querySelectorAll: s => s === '.tiles .card' ? cards : [] };
  return { root, cards, parts, changed };
}
test('carried commits and merges keep the failed-read badge while their source time is still fresh', () => {
  const { root, cards } = page(), since = new Date(Date.now() - 300000).toISOString();
  const stats = { commits: { total: 5, stale_since: since }, merges: { last_24_hours: 2, stale_since: since }, prsMergedTotal: 9,
    issues: { counts: { total: 3, resolved: 1 } }, followups: { openItems: 4, openedLast7Days: 1, oldestDays: 2 } };
  assert.equal(applyRoadmap(root, { ...value(), stats: { 'danswett/agent-bridge': stats } }), true);
  assert.match(cards[2].innerHTML, /All issues, not planned completion/);
  assert.match(cards[3].innerHTML, /4<small>open follow-up items<\/small>/);
  for (const card of cards.slice(0, 2)) {
    assert.match(card.innerHTML, /<span class="stale-badge">Stale<\/span><div class="sub">Last good value from [^<]+ PT<\/div>/);
    assert.equal(card.innerHTML.match(/class="stale-badge"/g).length, 1, 'one failed-read badge per tile');
  }
  assert.doesNotMatch(cards[2].innerHTML, /stale-badge/);
});
test('an unchanged chart, epic or blocker subtree is kept; a changed one is replaced', () => {
  const { root, parts, changed } = page();
  const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const epics = [{ number: 1, title: 'One', closed: 1, open: 1, priority_order: 1, open_prs: 0, merged_last_24h: 0, blockers: [] }];
  const stats = { merges: { last_24_hours: 2 } };
  parts['.charts'].dataset.sum = digest(renderCharts(stats));
  parts['.epics'].dataset.sum = digest(renderEpics(epics, escape));
  parts['[aria-labelledby="h-bl"]'].dataset.sum = digest(renderBlockers(epics, escape));
  assert.equal(applyRoadmap(root, { ...value(), epics, stats: { 'danswett/agent-bridge': stats } }), true);
  assert.deepEqual(changed, [], 'a newer snapshot with the same content keeps open disclosures and focus');
  assert.equal(applyRoadmap(root, { ...value(), updatedAt: new Date(Date.now() + 1000).toISOString(),
    epics: [{ ...epics[0], closed: 2, open: 0 }], stats: { 'danswett/agent-bridge': stats } }), true);
  assert.deepEqual(changed, ['epics'], 'only the epic list changed');
});
test('a kept chart subtree takes the new snapshot time on its source-time badges', () => {
  const { root, parts } = page(), badge = { dataset: { inputGeneratedAt: 'old' } }, missing = { dataset: { inputGeneratedAt: '' } }, stats = { merges: { last_24_hours: 2 } };
  parts['.charts'].dataset.sum = digest(renderCharts(stats));
  parts['.charts'].querySelectorAll = selector => selector.includes('data-input') ? [badge, missing] : [];
  const at = new Date().toISOString();
  assert.equal(applyRoadmap(root, { ...value(), updatedAt: at, stats: { 'danswett/agent-bridge': stats } }), true);
  assert.equal(badge.dataset.inputGeneratedAt, at);
  assert.equal(missing.dataset.inputGeneratedAt, '', 'a missing input stays Stale');
});
test('data-only publication creates or updates just the live branch with no deployment', async () => {
  for (const exists of [false, true]) {
    const calls = [], payload = value();
    await publishLive(payload, async (url, options) => {
      calls.push({ url, ...options });
      if (options.method === 'GET') return new Response(exists ? '{"sha":"old"}' : '{}', { status: exists ? 200 : 404 });
      return new Response('{}');
    }, { GITHUB_REPOSITORY: 'fixture/roadmap', GITHUB_SHA: 'base', GH_TOKEN: 'unit-test-placeholder' });
    const write = JSON.parse(calls.at(-1).body);
    assert.equal(write.branch, 'live-data'); assert.equal(write.sha, exists ? 'old' : undefined);
    assert.deepEqual(JSON.parse(Buffer.from(write.content, 'base64')), payload);
    assert.equal(calls.filter(call => call.method === 'POST').length, exists ? 0 : 1);
    assert.ok(calls.every(call => !/dispatch|pages/.test(call.url)));
  }
  await assert.rejects(publishLive({ ...value(), updatedAt: new Date(Date.now() - 2700001).toISOString() }), /expired/);
  await assert.rejects(publishLive(value(), async () => new Response('{}', { status: 403 }),
    { GITHUB_REPOSITORY: 'fixture/roadmap' }), /403/);
});

// A minimal list element: assigning innerHTML builds nodes for each epic, disclosure, summary and link, as a browser would.
function epicList(doc) {
  const list = { dataset: {}, ownerDocument: doc, nodes: [], parentElement: { querySelectorAll: () => [] },
    querySelectorAll(selector) { return this.nodes.filter(node => selector.split(', ').includes(node.localName)); },
    set innerHTML(html) {
      let epic = null;
      this.nodes = [...html.matchAll(/<li class="card epic[^"]*" data-epic="(\d+)"|<(details|summary)\b|<a href="([^"]+)"/g)].map(([, number, tag, href]) => {
        if (number) { epic = number; return null; }
        const own = epic;
        return { localName: tag ?? 'a', open: false, epic: own, getAttribute: name => name === 'href' ? href ?? null : null,
          closest: () => own ? { dataset: { epic: own } } : null, focus() { doc.activeElement = this; } };
      }).filter(Boolean);
    } };
  return list;
}
const blockedEpic = (number, priority) => ({ number, title: `Epic ${number}`, closed: 1, open: 1, priority_order: priority, open_prs: 0, merged_last_24h: 0,
  blockers: [9], blockedChildren: [{ number: 100 + number, title: 'Child', blockers: [{ number: 9, title: 'Cause', reason: 'waiting', clearsIt: 'Quality' }] }] });
test('a reordered epic list restores focus and disclosure by epic number and drops state for removed epics', () => {
  const { root, parts } = page(), doc = { activeElement: null }, list = epicList(doc), stats = { 'danswett/agent-bridge': {} };
  parts['.epics'] = list;
  const apply = (epics, offset) => applyRoadmap(root, { ...value(), updatedAt: new Date(Date.now() + offset).toISOString(), epics, stats }, undefined);
  const at = (number, localName) => list.nodes.find(node => node.epic === String(number) && node.localName === localName);
  assert.equal(apply([blockedEpic(1, 1), blockedEpic(2, 2), blockedEpic(3, 3)], 1000), true);
  at(1, 'details').open = true; at(3, 'details').open = true;
  doc.activeElement = at(1, 'a');
  // Epic 1 swaps priority with epic 2 and epic 3 disappears.
  assert.equal(apply([blockedEpic(1, 2), blockedEpic(2, 1)], 2000), true);
  assert.deepEqual(list.nodes.filter(node => node.localName === 'details').map(node => [node.epic, node.open]), [['2', false], ['1', true]]);
  assert.equal(doc.activeElement, at(1, 'a'), 'focus follows epic 1, not its old position');
  assert.equal(doc.activeElement.getAttribute('href'), 'https://github.com/danswett/agent-bridge/issues/1');
  doc.activeElement = at(1, 'summary');
  assert.equal(apply([blockedEpic(2, 1)], 3000), true);
  assert.ok(!list.nodes.includes(doc.activeElement), 'focus is not moved onto another epic when its epic is gone');
});