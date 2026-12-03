import { validatePeopleCounts, renderPeopleCounts } from './people-at-work.mjs';
import { validateFleetCounts, renderFleetCounts, renderMergedCounts } from './fleet-counts.mjs';
import { updatePeopleFreshness } from './people-freshness.mjs';
import { validateCost, renderCostTile } from './cost.mjs';
import { applyRoadmap, liveAgeText, updateLiveAge, refreshActiveWork, setupActiveWork } from './live-public.mjs';
import { staleBadge } from './stale.mjs';
import { validateFleetInflight, renderFleetInflight } from './fleet-inflight.mjs';

const source = 'https://raw.githubusercontent.com/danswett/slipgates-roadmap/fleet-counts/';
const unavailable = '<div class="none">Unavailable</div>';
const active = new WeakMap();
const rendered = new WeakMap(), liveFleet = new WeakMap(), lastGood = new WeakMap();
function retained(html, at) {
  const badge = (html.includes('class="stale-badge"') ? '' : staleBadge({ stale_since: at })) +
    `<div class="sub"><time data-live-counts-age datetime="${at}">${liveAgeText(at)}</time></div>`;
  return html.includes('</h2>') ? html.replace('</h2>', `</h2>${badge}`) : html + badge;
}
function replace(target, html) {
  if (rendered.get(target) === html) return;
  const opened = [...(target.querySelectorAll?.('details') ?? [])].map(details => details.open);
  const focused = [...(target.querySelectorAll?.('summary') ?? [])].indexOf(target.ownerDocument?.activeElement);
  target.innerHTML = html; rendered.set(target, html);
  [...(target.querySelectorAll?.('details') ?? [])].forEach((details, i) => { details.open = opened[i] ?? false; });
  // The replaced subtree drops the focused summary; focus its replacement so a background refresh does not interrupt the keyboard user.
  if (focused >= 0) target.querySelectorAll('summary')[focused]?.focus({ preventScroll: true });
}
async function readBounded(response, limit = 65536) {
  if (!response.ok || !response.body) throw new Error('Public counts unavailable');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Public counts too large');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { await reader.cancel(); }
}

export function expireInflight(root, now = Date.now()) {
  const target = root.querySelector('[data-live-counts="inflight"]'), at = target?.dataset?.inflightGeneratedAt;
  if (at && (now - Date.parse(at) > 7200000 || now - Date.parse(at) < -60000)) {
    replace(target, renderFleetInflight()); lastGood.delete(target);
    target.dataset.liveState = 'unavailable'; target.dataset.inflightGeneratedAt = '';
  }
}

export async function refreshLiveCounts(root, request = globalThis.fetch, preserve = false) {
  active.get(root)?.forEach(controller => controller.abort());
  const controllers = []; active.set(root, controllers);
  const merged = root.querySelector('[data-live-merged]');
  const total = Number(merged?.dataset.total), recent = Number(merged?.dataset.recent);
  const publicGeneratedAt = merged?.dataset.generatedAt;
  const updateMerged = (stale = false) => {
    if (!merged) return;
    const value = liveFleet.get(root), html = renderMergedCounts(total, recent, value, publicGeneratedAt);
    replace(merged, stale && value?.prsMergedTotal !== undefined ? retained(html, value.generatedAt) : html);
  };
  if (!preserve || liveFleet.has(root))
    updateMerged(root.querySelector('[data-live-counts="fleet"]')?.dataset.liveState === 'stale');
  await Promise.all([
    ['people', 'people-at-work.json', validatePeopleCounts, renderPeopleCounts],
    ['fleet', 'fleet-counts.json', validateFleetCounts, renderFleetCounts],
    ['cost', 'cost.json', validateCost, renderCostTile],
    ['inflight', 'fleet-inflight.json', validateFleetInflight, renderFleetInflight],
  ].map(async ([kind, file, validate, render]) => {
    const target = kind === 'cost' ? root.querySelector('[aria-labelledby="h-cost"]')?.parentElement : root.querySelector(`[data-live-counts="${kind}"]`);
    if (!target) return;
    const fallback = kind === 'fleet' ? renderFleetCounts() : kind === 'cost' ? renderCostTile() : kind === 'inflight' ? renderFleetInflight() : unavailable;
    if (!preserve && !lastGood.has(target)) { rendered.delete(target); replace(target, fallback); }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
    controllers.push(controller);
    try {
      const response = await request(`${source}${file}?t=${Date.now()}`, { credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal });
      const value = validate(await readBounded(response), Date.now(), Infinity);
      if (active.get(root) !== controllers) return;
      if (!value) throw new Error('Public counts invalid');
      const html = render(value);
      replace(target, html);
      lastGood.set(target, { html, generatedAt: value.generatedAt });
      if (kind === 'cost') target.dataset.costGeneratedAt = value.generatedAt;
      if (kind === 'inflight') target.dataset.inflightGeneratedAt = value.generatedAt;
      if (kind === 'fleet') {
        liveFleet.set(root, value);
        updateMerged();
      }
      target.dataset.liveState = 'ready';
    } catch {
      if (active.get(root) !== controllers) return;
      console.error('Live counts unavailable.');
      const good = kind === 'inflight' ? undefined : lastGood.get(target);
      if (kind === 'inflight') { lastGood.delete(target); target.dataset.inflightGeneratedAt = ''; }
      replace(target, good ? retained(good.html, good.generatedAt) : fallback);
      if (kind === 'fleet') {
        if (!good) liveFleet.delete(root);
        updateMerged(Boolean(good));
      }
      target.dataset.liveState = good ? 'stale' : 'unavailable';
    } finally { clearTimeout(timer); controller.abort(); updatePeopleFreshness(root); updateLiveAge(root); }
  }));
}

export async function refreshLivePublic(root, request = globalThis.fetch) {
  if (!root.querySelector('header .stamp time')) return;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await request(`https://raw.githubusercontent.com/danswett/slipgates-roadmap/live-data/roadmap.json?t=${Date.now()}`,
      { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal });
    applyRoadmap(root, await readBounded(response, 1048576), liveFleet.get(root));
  } catch {
    console.error('Live roadmap unavailable; retaining original source times.');
  } finally { clearTimeout(timer); controller.abort(); refreshActiveWork(root); }
}

if (typeof document !== 'undefined') {
  setupActiveWork(document);
  expireInflight(document);
  let running = false;
  const refresh = async (preserve = false) => {
    if (running) return;
    running = true;
    try { await refreshLivePublic(document); await refreshLiveCounts(document, globalThis.fetch, preserve); }
    finally { running = false; }
  };
  void refresh();
  setInterval(() => { if (!document.hidden) void refresh(true); }, 30000);
  const update = () => { updatePeopleFreshness(document); updateLiveAge(document); expireInflight(document); };
  setInterval(update, 1000);
  document.addEventListener('visibilitychange', update);
  globalThis.addEventListener('pageshow', (event) => {
    if (event.persisted) void refresh();
    else update();
  });
}
