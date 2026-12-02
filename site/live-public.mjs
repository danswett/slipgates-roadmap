import { validEpicDetails, renderEpics, renderBlockers, renderNeedsBlocker } from './epics.mjs';
import { renderCharts } from './charts.mjs';
import { renderMergedCounts } from './fleet-counts.mjs';
import { inputBadge, isFresh } from './freshness.mjs';

const whole = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000000;
const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const count = n => whole(n) ? n : 'Data unavailable';
export function validRoadmap(value, now = Date.now()) {
  return value && !Object.hasOwn(value, 'error') && !Object.hasOwn(value, 'unavailable') && typeof value.updatedAt === 'string' &&
    Number.isFinite(Date.parse(value.updatedAt)) && Date.parse(value.updatedAt) <= now + 60000 &&
    value.stats && typeof value.stats === 'object' && !Array.isArray(value.stats) &&
    Array.isArray(value.epics) && value.epics.every(e => e && typeof e.title === 'string' &&
      [e.number, e.closed, e.open].every(whole) && validEpicDetails(e));
}
export function updateLiveAge(root, now = Date.now()) {
  const time = root.querySelector('header .stamp time');
  if (!time || !Number.isFinite(Date.parse(time.dateTime))) return;
  for (const badge of root.querySelectorAll('[data-input-generated-at]')) badge.hidden = isFresh(badge.dataset.inputGeneratedAt, now);
  const seconds = Math.max(0, Math.floor((now - Date.parse(time.dateTime)) / 1000));
  const age = seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h`;
  time.textContent = `${age} ago (${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles',
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(time.dateTime))} PT)`;
}
export function applyRoadmap(root, value, fleet) {
  if (!validRoadmap(value)) throw new Error('Public roadmap invalid');
  const time = root.querySelector('header .stamp time'), cards = root.querySelectorAll('.tiles .card');
  if (!time || cards.length !== 4 || Date.parse(value.updatedAt) <= Date.parse(time.dateTime)) return false;
  const at = value.updatedAt, stats = value.stats['danswett/agent-bridge'] ?? {};
  const epics = value.epics.filter(e => !e.repository || e.repository === 'danswett/agent-bridge');
  const done = epics.reduce((n, e) => n + e.closed, 0), total = epics.reduce((n, e) => n + e.closed + e.open, 0);
  const percent = total ? Math.round(done / total * 100) : 0;
  root.querySelector('.hero-bar .big').textContent = `${percent}%`;
  root.querySelector('.hero-bar .lbl').textContent = `${done} of ${total} planned slices done across ${epics.length} epics`;
  const bar = root.querySelector('.hero-bar [role="progressbar"]');
  bar.setAttribute('aria-valuemax', total); bar.setAttribute('aria-valuenow', done);
  bar.setAttribute('aria-valuetext', `${done} of ${total} slices done`); bar.querySelector('i').style.setProperty('--p', `${percent}%`);
  const tile = (index, html, generatedAt) => {
    const card = cards[index];
    card.innerHTML = card.querySelector('h2').outerHTML + inputBadge(generatedAt) + html;
  };
  tile(0, `<div class="${whole(stats.commits?.total) ? 'stat num' : 'none'}">${count(stats.commits?.total)}</div><div class="sub">on main, all time</div>`, stats.commits?.stale_since ?? at);
  const carried = [stats.merges?.stale_since, stats.pull_requests?.stale_since].filter(stamp => stamp !== undefined);
  const publicAt = !carried.length ? at : carried.every(stamp => typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)))
    ? carried.sort((a, b) => Date.parse(a) - Date.parse(b))[0] : '';
  tile(1, `<div data-live-merged data-total="${count(stats.prsMergedTotal)}" data-recent="${count(stats.merges?.last_24_hours)}" data-generated-at="${escape(publicAt)}">${renderMergedCounts(stats.prsMergedTotal, stats.merges?.last_24_hours, fleet, publicAt)}</div>`, publicAt);
  const issues = stats.issues?.counts;
  const issueBar = whole(issues?.resolved) && whole(issues?.total) && issues.total >= issues.resolved
    ? `<div class="bar sm" role="progressbar" aria-label="Issues resolved" aria-valuemin="0" aria-valuemax="${issues.total}" aria-valuenow="${issues.resolved}" aria-valuetext="${issues.resolved} of ${issues.total} resolved"><i style="--p:${issues.total ? Math.round(issues.resolved / issues.total * 100) : 0}%"></i></div>` : '';
  tile(2, `<div class="stat num">${count(issues?.resolved)}<small>of ${count(issues?.total)}</small></div>${issueBar}`, at);
  root.querySelector('.charts').outerHTML = renderCharts(stats, at);
  const list = root.querySelector('.epics'); list.innerHTML = renderEpics(epics, escape);
  for (const badge of list.parentElement.querySelectorAll('[data-input-generated-at]')) badge.dataset.inputGeneratedAt = at;
  root.querySelector('[aria-labelledby="h-bl"]').outerHTML = renderBlockers(epics, escape);
  const needs = root.querySelector('[aria-labelledby="h-need"]'), html = renderNeedsBlocker(epics, escape);
  if (needs) needs.outerHTML = html;
  else if (html) root.querySelector('main').insertAdjacentHTML('beforeend', html);
  time.dateTime = at; updateLiveAge(root);
  return true;
}
