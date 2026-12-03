import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validRoadmap, applyRoadmap, updateLiveAge, digest } from './live-public.mjs';
import { renderCharts } from './charts.mjs';
import { renderEpics, renderBlockers } from './epics.mjs';
import { refreshLivePublic } from './live-counts.mjs';
import { publishLive } from '../tools/publish-live.mjs';

const value = () => ({ updatedAt: new Date().toISOString(), epics: [], stats: {} });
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
function page() {
  const changed = [], el = (name, extra = {}) => Object.assign({ name, dataset: {}, style: { setProperty() {} }, setAttribute() {},
    querySelector: () => el(), querySelectorAll: () => [], replaceWith() { changed.push(name); },
    ownerDocument: { activeElement: null, createElement: () => ({ content: { firstElementChild: el(name) } }) } }, extra);
  const time = { dateTime: new Date(Date.now() - 120000).toISOString(), textContent: '' };
  const cards = [0, 1, 2, 3, 4].map(() => ({ innerHTML: '', querySelector: () => ({ outerHTML: '<h2>T</h2>' }) }));
  const list = el('epics', { parentElement: el() });
  Object.defineProperty(list, 'innerHTML', { set() { changed.push('epics'); } });
  const parts = { 'header .stamp time': time, '.charts': el('charts'), '.epics': list, '[aria-labelledby="h-bl"]': el('blockers'),
    '[aria-labelledby="h-need"]': null, main: el('main', { insertAdjacentHTML() { changed.push('needs'); } }) };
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
