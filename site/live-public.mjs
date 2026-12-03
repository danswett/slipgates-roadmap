import { validEpicDetails, renderEpics, renderBlockers, renderNeedsBlocker, renderOrder } from './epics.mjs';
import { renderCharts } from './charts.mjs';
import { renderMergedCounts } from './fleet-counts.mjs';
import { inputBadge, isFresh } from './freshness.mjs';
import { staleBadge } from './stale.mjs';
import { renderPeopleCounts } from './people-at-work.mjs';
import { renderCostTile } from './cost.mjs';
import { renderFollowups } from './followups.mjs';
import { renderNeedsYou, renderInFlight, renderLanded, validateActiveWork } from './active-work.mjs';

export const heroIntro = '<h1>Where Slipgates stands</h1><p class="lede">Progress on each epic, and how fast the work is landing. Public repository data only.</p>';
export const clock = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2.5"/></svg>';
const whole = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000000;
const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const count = n => whole(n) ? n : 'Data unavailable';
// A short content hash of rendered markup. Build and live refresh stamp it as data-sum, so a refresh can keep an unchanged subtree
// (its open disclosures and focus) without comparing serialized DOM, which differs from the source markup.
export function digest(html) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < html.length; i++) { const c = html.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
// sumHtml: the markup the sum covers when the stamped markup also carries time-dependent badges.
export const stamped = (html, sumHtml = html) => html.replace(/^(<[a-z][^>]*)>/, (tag, open) => `${open} data-sum="${digest(sumHtml)}">`);
// Pairs each matching node with a stable key: its epic number (data-epic), element name, link target and order among identical keys.
// A reorder or insertion therefore never moves state to a different epic.
function keyed(el, selector) {
  const seen = new Map();
  return [...el.querySelectorAll(selector)].map(node => {
    const base = `${node.closest('[data-epic]')?.dataset.epic ?? ''}|${node.localName}|${node.getAttribute('href') ?? ''}`;
    const n = seen.get(base) ?? 0; seen.set(base, n + 1);
    return [`${base}|${n}`, node];
  });
}
// Replaces a subtree only when its markup changed, keeping open disclosures and keyboard focus by stable key.
// State whose key is gone from the new markup is dropped.
function keep(el, html, inner = false, sumHtml = html) {
  const sum = digest(sumHtml);
  if (el.dataset.sum === sum) return el;
  const doc = el.ownerDocument, open = new Map(keyed(el, 'details').map(([key, d]) => [key, d.open]));
  const focused = keyed(el, 'summary, a').find(([, node]) => node === doc.activeElement)?.[0];
  let next = el;
  if (inner) el.innerHTML = html;
  else { const t = doc.createElement('template'); t.innerHTML = html; next = t.content.firstElementChild; el.replaceWith(next); }
  next.dataset.sum = sum;
  keyed(next, 'details').forEach(([key, d]) => { d.open = open.get(key) ?? d.open; });
  if (focused !== undefined) keyed(next, 'summary, a').find(([key]) => key === focused)?.[1].focus({ preventScroll: true });
  return next;
}
// The empty sections a page deployed without data lacks; applyRoadmap fills them like a built page.
const heroBar = '<div class="row"><span class="big num"></span><span class="lbl"></span></div><div class="bar" role="progressbar" aria-label="All epics" aria-valuemin="0"><i></i></div>';
const skeleton = () => `<section class="hero">${heroIntro}
<div class="hero-bar">${heroBar}</div></section>
<div class="grid tiles" aria-label="Totals">${['Commits', 'Pull requests merged', 'Issues resolved', 'Follow-up debt'].map(title => `<div class="card"><h2>${title}</h2></div>`).join('\n')}
<div class="card"><h2>People at work</h2><div data-live-counts="people">${renderPeopleCounts()}</div></div></div><div class="grid">${renderCostTile()}</div><div class="grid charts"></div>
<section class="grid" aria-labelledby="h-ep"><h2 id="h-ep">Epics</h2>${inputBadge(null)}${renderOrder()}${renderNeedsYou()}<ul class="epics"></ul></section>${renderInFlight()}${renderLanded()}<section class="card block" aria-labelledby="h-bl"></section>`;
export function validRoadmap(value, now = Date.now()) {
  return value && !Object.hasOwn(value, 'error') && !Object.hasOwn(value, 'unavailable') && typeof value.updatedAt === 'string' &&
    Number.isFinite(Date.parse(value.updatedAt)) && Date.parse(value.updatedAt) <= now + 60000 &&
    value.stats && typeof value.stats === 'object' && !Array.isArray(value.stats) &&
    Array.isArray(value.epics) && value.epics.every(e => e && typeof e.title === 'string' &&
      [e.number, e.closed, e.open].every(whole) && validEpicDetails(e));
}
export function liveAgeText(at, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  const age = seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h`;
  return `${age} ago (${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles',
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(at))} PT)`;
}
export function updateLiveAge(root, now = Date.now()) {
  const time = root.querySelector('header .stamp time');
  for (const badge of root.querySelectorAll('[data-input-generated-at]')) badge.hidden = isFresh(badge.dataset.inputGeneratedAt, now);
  for (const node of [...(time ? [time] : []), ...root.querySelectorAll('[data-live-counts-age]')])
    if (Number.isFinite(Date.parse(node.dateTime))) node.textContent = liveAgeText(node.dateTime, now);
}
const activeSnapshots = new WeakMap();
export function setupActiveWork(root) {
  for (const d of root.querySelectorAll('[data-active-flight] > details'))
    d.open = globalThis.matchMedia?.('(min-width: 60rem)').matches ?? false;
  const seed = root.querySelector('[data-active-snapshot]')?.dataset.activeSnapshot;
  if (!seed || activeSnapshots.has(root)) return;
  try {
    const value = JSON.parse(seed);
    if (!Array.isArray(value?.epics) || !value.epics.every(e => e && whole(e.number) && typeof e.title === 'string' && validEpicDetails(e)) ||
        !(value.activeWork === null || validateActiveWork(value.activeWork))) throw new SyntaxError('Invalid active seed');
    activeSnapshots.set(root, value);
    refreshActiveWork(root);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    console.error('Baked active work invalid; awaiting live data.');
  }
}
export function refreshActiveWork(root, value = activeSnapshots.get(root), now = Date.now()) {
  if (!value) return;
  activeSnapshots.set(root, value);
  const epics = value.epics.filter(e => !e.repository || e.repository === 'danswett/agent-bridge');
  for (const [selector, render] of [['[data-active-needs]', renderNeedsYou], ['[data-active-flight]', renderInFlight], ['[data-active-landed]', renderLanded]]) {
    const target = root.querySelector(selector);
    if (target) keep(target, render(value.activeWork, epics, now));
  }
}
export function applyRoadmap(root, value, fleet, now = Date.now()) {
  if (!validRoadmap(value)) throw new Error('Public roadmap invalid');
  let time = root.querySelector('header .stamp time'), cards = root.querySelectorAll('.tiles .card');
  if (!time || Date.parse(value.updatedAt) < Date.parse(time.dateTime)) return false;
  if (Date.parse(value.updatedAt) === Date.parse(time.dateTime)) { refreshActiveWork(root, value, now); return false; }
  if (cards.length !== 5) {
    // A page deployed without data (an unavailable build) recovers from the first valid newer snapshot.
    const hero = root.querySelector('main > .hero');
    if (cards.length || !hero) return false;
    hero.outerHTML = skeleton();
    setupActiveWork(root);
    time.closest('.stamp').outerHTML = `<span class="stamp">${clock}<span>Updated <time datetime="${escape(time.dateTime)}"></time></span></span>`;
    time = root.querySelector('header .stamp time'); cards = root.querySelectorAll('.tiles .card');
  }
  const at = value.updatedAt, stats = value.stats['danswett/agent-bridge'] ?? {};
  const epics = value.epics.filter(e => !e.repository || e.repository === 'danswett/agent-bridge');
  const done = epics.reduce((n, e) => n + e.closed, 0), total = epics.reduce((n, e) => n + e.closed + e.open, 0);
  const percent = total ? Math.round(done / total * 100) : 0;
  const heroBarEl = root.querySelector('.hero-bar');
  if (!total) heroBarEl.innerHTML = '<p class="none">No slices planned</p>';
  else {
    if (!heroBarEl.querySelector('.big')) heroBarEl.innerHTML = heroBar;
    heroBarEl.querySelector('.big').textContent = `${percent}%`;
    heroBarEl.querySelector('.lbl').textContent = `${done} of ${total} planned slices done across ${epics.length} epics`;
    const bar = heroBarEl.querySelector('[role="progressbar"]');
    bar.setAttribute('aria-valuemax', total); bar.setAttribute('aria-valuenow', done);
    bar.setAttribute('aria-valuetext', `${done} of ${total} slices done`); bar.querySelector('i').style.setProperty('--p', `${percent}%`);
  }
  // A carried value (stale_since) always shows the failed-read badge with its last good time; the age badge covers the rest.
  const tile = (index, html, generatedAt, carried) => {
    const card = cards[index];
    card.innerHTML = card.querySelector('h2').outerHTML + (carried ? '' : inputBadge(generatedAt)) + html;
  };
  tile(0, `<div class="${whole(stats.commits?.total) ? 'stat num' : 'none'}">${count(stats.commits?.total)}</div>${staleBadge(stats.commits)}<div class="sub">on main, all time</div>`,
    stats.commits?.stale_since ?? at, stats.commits?.stale_since !== undefined);
  const carried = [stats.merges?.stale_since, stats.pull_requests?.stale_since].filter(stamp => stamp !== undefined);
  const publicAt = !carried.length ? at : carried.every(stamp => typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)))
    ? carried.sort((a, b) => Date.parse(a) - Date.parse(b))[0] : '';
  tile(1, `<div data-live-merged data-total="${count(stats.prsMergedTotal)}" data-recent="${count(stats.merges?.last_24_hours)}" data-generated-at="${escape(publicAt)}">${renderMergedCounts(stats.prsMergedTotal, stats.merges?.last_24_hours, fleet, publicAt)}</div>${staleBadge(stats.merges, stats.pull_requests)}`,
    publicAt, carried.length > 0);
  tile(2, `<div class="stat num">${count(stats.issues?.counts?.resolved)}<small>of ${count(stats.issues?.counts?.total)}</small></div><div class="sub">All issues, not planned completion</div>`, at);
  tile(3, renderFollowups(stats.followups), at, !stats.followups);
  // The sum covers the charts without their source-time badges, so a newer snapshot with the same numbers keeps the subtree.
  const charts = keep(root.querySelector('.charts'), renderCharts(stats, at), false, renderCharts(stats));
  // An empty time marks a missing input; it stays Stale.
  for (const badge of charts.querySelectorAll('[data-input-generated-at]')) if (badge.dataset.inputGeneratedAt) badge.dataset.inputGeneratedAt = at;
  const list = root.querySelector('.epics'); keep(list, renderEpics(epics, escape), true);
  const order = root.querySelector('[data-roadmap-order]');
  if (order) keep(order, renderOrder(value.order));
  refreshActiveWork(root, value, now);
  for (const badge of list.parentElement.querySelectorAll('[data-input-generated-at]')) badge.dataset.inputGeneratedAt = at;
  const blockers = keep(root.querySelector('[aria-labelledby="h-bl"]'), renderBlockers(epics, escape));
  const needs = root.querySelector('[aria-labelledby="h-need"]'), html = renderNeedsBlocker(epics, escape);
  if (needs && html) keep(needs, html);
  else if (needs) needs.remove();
  else if (html) blockers.insertAdjacentHTML('afterend', stamped(html));
  time.dateTime = at; updateLiveAge(root);
  return true;
}
