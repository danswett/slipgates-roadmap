import { staleBadge } from './stale.mjs';
import { MAX_AGE } from './freshness.mjs';
// Cost per merge tile: the public aggregate cost.json (units per merge, units by role, coordination share, 7 days).
// Aggregates only. Validated field by field; a bad or missing file is Data unavailable, an old one shows the shared Stale badge.
export const COST_TARGET = 300;
const STALE_AFTER = MAX_AGE;
const ROLES = ['Lead', 'Chief', 'Builder', 'Reviewer', 'Owner', 'Unattributed'];
const INPUT_ROLES = [...ROLES, 'Other'];
const STACK = ['Builder', 'Reviewer', 'Chief', 'Lead', 'Owner', 'Unattributed'];  // bottom to top, fixed; each role keeps one colour class (role-*) in style.css
const SERIES_KEYS = ['day', 'units', 'merges', 'unitsPerMerge', 'coordinationSharePct'];
// A day's optional per-role split (files from before it carry none): each role exact, bounded and consistent with that day's merges.
const dayRoles = (d) => !Object.hasOwn(d, 'roles') || (d.roles && typeof d.roles === 'object' && !Array.isArray(d.roles) &&
  Object.entries(d.roles).every(([name, r]) => INPUT_ROLES.includes(name) && exact(r, ['units', 'unitsPerMerge']) && whole(r.units, 1e9) &&
    orNull(num)(r.unitsPerMerge, 1e7) && (d.merges === null || consistent(r.units, d.merges, r.unitsPerMerge))));
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const withOptional = (value, keys, optional) => value && typeof value === 'object' && !Array.isArray(value) &&
  keys.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => keys.includes(key) || optional.includes(key));
// The optional Copilot usage the producer publishes at the top level and on each series day; ratios must follow from the container's merges.
const COPILOT_FIGURES = ['calls', 'units', 'unitsPerMerge', 'aiCredits', 'aiCreditsPerMerge'];
const copilotFigures = (r, merges) => exact(r, COPILOT_FIGURES) && whole(r.calls, 1e12) && num(r.units, 1e12) &&
  orNull(num)(r.unitsPerMerge, 1e7) && orNull(num)(r.aiCredits, 1e12) && orNull(num)(r.aiCreditsPerMerge, 1e7) &&
  (r.aiCredits !== null || r.aiCreditsPerMerge === null) && consistent(r.units, merges, r.unitsPerMerge);
const copilotOk = (c, merges) => exact(c, [...COPILOT_FIGURES, 'complete', 'vmsReporting', 'incompleteVms', 'byRole']) &&
  copilotFigures(Object.fromEntries(COPILOT_FIGURES.map((key) => [key, c[key]])), merges) && typeof c.complete === 'boolean' &&
  whole(c.vmsReporting, 1e4) && whole(c.incompleteVms, 1e4) && c.byRole && typeof c.byRole === 'object' && !Array.isArray(c.byRole) &&
  Object.entries(c.byRole).every(([name, r]) => INPUT_ROLES.includes(name) && copilotFigures(r, merges));
const copilotAbsentOrOk = (v) => !Object.hasOwn(v, 'copilot') || copilotOk(v.copilot, v.merges);
const whole = (n, high) => Number.isInteger(n) && n >= 0 && n <= high;
const num = (n, high) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= high;
const orNull = (check) => (n, high) => n === null || check(n, high);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const consistent = (units, merges, ratio) => merges === null || merges === 0 ? ratio === null
  : ratio !== null && Math.abs(ratio - units / merges) <= 0.1;  // a ratio must follow from its own units and merges
const unavailable = (reason) => { console.error(`Cost unavailable: ${reason}`); return undefined; };

export function validateCost(value, now = Date.now()) {
  const top = ['schema', 'generatedAt', 'day', 'units', 'merges', 'unitsPerMerge', 'coordinationSharePct', 'roles', 'series'];
  if (!withOptional(value, top, ['copilot']) || value.schema !== 1 || !isDay(value.day) || !whole(value.units, 1e9) ||
    !orNull(whole)(value.merges, 1e6) || !orNull(num)(value.unitsPerMerge, 1e7) || !orNull(num)(value.coordinationSharePct, 100) ||
    !copilotAbsentOrOk(value))
    return unavailable('invalid schema');
  if (!consistent(value.units, value.merges, value.unitsPerMerge)) return unavailable('inconsistent ratio');
  if (typeof value.generatedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value.generatedAt) ||
    !Number.isFinite(Date.parse(value.generatedAt)) || Date.parse(value.generatedAt) - now > 60000) return unavailable('invalid timestamp');
  if (!value.roles || typeof value.roles !== 'object' || Array.isArray(value.roles) ||
    !Object.entries(value.roles).every(([name, r]) => INPUT_ROLES.includes(name) && exact(r, ['units', 'unitsPerMerge']) &&
      whole(r.units, 1e9) && orNull(num)(r.unitsPerMerge, 1e7))) return unavailable('invalid roles');
  if (!Array.isArray(value.series) || value.series.length !== 7 ||
    !value.series.every((d) => withOptional(d, SERIES_KEYS, ['roles', 'copilot']) && isDay(d.day) &&
      orNull(whole)(d.units, 1e9) && orNull(whole)(d.merges, 1e6) && orNull(num)(d.unitsPerMerge, 1e7) && orNull(num)(d.coordinationSharePct, 100) &&
      dayRoles(d) && copilotAbsentOrOk(d)))
    return unavailable('invalid series');
  const days = value.series.map((d) => d.day);
  if (days.some((d, i) => i && d <= days[i - 1]) || days[6] !== value.day ||
    !value.series.every((d) => d.units === null ? d.merges === null && d.unitsPerMerge === null : consistent(d.units, d.merges, d.unitsPerMerge)))
    return unavailable('series out of order or inconsistent');
  return value;
}

const card = (body) => `<section class="card cost" aria-labelledby="h-cost"><h2 id="h-cost">Cost per merge</h2>${body}</section>`;
const fmt = (n) => Number(n.toFixed(1)).toString();
const pacific = (at) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles',
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(at)) + ' PT';
const roleBuckets = (source) => {
  const roles = { ...source }, old = roles.Other, current = roles.Unattributed;
  if (old) {
    roles.Unattributed = { units: old.units + (current?.units ?? 0),
      unitsPerMerge: old.unitsPerMerge === null || current?.unitsPerMerge === null ? null : old.unitsPerMerge + (current?.unitsPerMerge ?? 0) };
    delete roles.Other;
  }
  return roles;
};

export function renderCostTile(cost, now = Date.now()) {
  if (!cost) return card('<p class="none">Data unavailable</p>');
  const cp = cost.copilot;
  const unmeasured = !cp && cost.units === 0;
  const ratio = cp ? cp.unitsPerMerge : unmeasured ? null : cost.unitsPerMerge;
  const old = now - Date.parse(cost.generatedAt) > STALE_AFTER;
  const shown = ratio === null ? null : Number(fmt(ratio));  // the verdict follows the number shown
  const verdict = ratio === null ? '' : shown > COST_TARGET ? ` (above the ${COST_TARGET} target)` : ` (within the ${COST_TARGET} target)`;
  const merged = cp && cost.merges ? ` across ${cost.merges} merge${cost.merges === 1 ? '' : 's'}` : '';
  const partial = cp && !cp.complete
    ? `<p class="sub partial">partial: ${cp.vmsReporting} of ${cp.vmsReporting + cp.incompleteVms} VMs reporting</p>` : '';
  const head = (cp ? '<p class="sub">Copilot usage units per merged PR (both repos)</p>'
    : '<p class="sub">Claude Code and Codex units only; Copilot CLI usage is not included. This is not total fleet cost.</p>') +
    (unmeasured ? '<div class="none">No usage recorded; Copilot cost not measured</div>'
    : ratio === null ? '<div class="none">Data unavailable</div>'
    : `<div class="stat num">${fmt(ratio)}<small>units per merge ${old ? `on ${cost.day}` : 'today'}${merged}, target ${COST_TARGET}${verdict}</small></div>`) + partial;
  const roleSource = roleBuckets(cp ? cp.byRole : cost.roles);
  const withData = ROLES.filter((name) => roleSource[name]);
  const nonZero = withData.filter((name) => roleSource[name].units > 0);
  const roles = (unmeasured ? [] : nonZero.length ? nonZero : withData).map((name) => {
    const r = roleSource[name];
    return `<tr><th scope="row">${name}</th><td>${r.unitsPerMerge === null ? 'Data unavailable' : fmt(r.unitsPerMerge)}</td><td>${fmt(r.units)}</td></tr>`;
  }).join('');
  const total = Object.values(roleSource).reduce((sum, r) => sum + r.units, 0);
  const splitKnown = nonZero.some((name) => name !== 'Unattributed');
  const share = unmeasured ? 'not measurable without recorded units'
    : !splitKnown ? null
    : cp ? (total > 0 ? `${fmt(((roleSource.Lead?.units ?? 0) + (roleSource.Chief?.units ?? 0)) / total * 100)}% of Copilot units` : 'not measurable without recorded units')
    : cost.coordinationSharePct === null ? 'not measurable without recorded units' : `${fmt(cost.coordinationSharePct)}% of recorded units`;
  const shareLine = share === null ? 'Role split not available yet.' : `Of all units, the coordination (Lead and Chief) share is ${share}.`;
  const value = (d) => d.copilot ? d.copilot.unitsPerMerge : d.units === 0 ? null : d.unitsPerMerge;  // null is a gap, never 0
  const rolesOf = (d) => roleBuckets(d.copilot ? d.copilot.byRole : d.roles ?? {});
  const attributionNote = roleSource.Unattributed || cost.series.some((d) => rolesOf(d).Unattributed)
    ? '<p class="sub">Unattributed: sessions the roster could not attribute.</p>' : '';
  const max = Math.max(COST_TARGET * 1.25, ...cost.series.map((d) => value(d) ?? 0));
  const y = (v) => (112 - v / max * 100).toFixed(1);
  const split = (d) => Object.keys(rolesOf(d)).length && Object.values(rolesOf(d)).every((r) => r.unitsPerMerge !== null);
  const bars = cost.series.map((d, i) => {
    if (value(d) === null) return '';
    const x = (8 + i * 78).toFixed(0), today = i === 6 ? ' today' : '';
    if (!split(d)) return `<rect class="cost-bar${today}" x="${x}" width="60" y="${y(value(d))}" height="${(112 - y(value(d))).toFixed(1)}"/>`;
    let base = 0;  // a card-coloured outline separates segments, so colour is never the only cue
    const segs = STACK.filter((name) => rolesOf(d)[name]?.unitsPerMerge > 0).map((name) => {
      const top = base + rolesOf(d)[name].unitsPerMerge, h = y(base) - y(top);
      const out = `<rect class="cost-seg role-${name.toLowerCase()}" x="${x}" width="60" y="${y(top)}" height="${h.toFixed(1)}"><title>${name}: ${fmt(rolesOf(d)[name].unitsPerMerge)}</title></rect>`;
      base = top; return out;
    }).join('');
    return `<g class="cost-day${today}">${segs}</g>`;
  }).join('');
  const anySplit = cost.series.some(split);
  const legend = anySplit ? `<ul class="cost-legend" aria-label="Roles, bottom to top">${STACK.map((name) =>
    `<li><span class="swatch role-${name.toLowerCase()}" aria-hidden="true"></span><span>${name}</span></li>`).join('')}</ul>` : '';
  const chart = `<svg class="spark" viewBox="0 0 560 120" role="img" aria-label="Units per merge over the last 7 days, target ${COST_TARGET}">
<line class="axis" x1="0" x2="560" y1="112" y2="112"/>${bars}<line class="cost-target" x1="0" x2="560" y1="${y(COST_TARGET)}" y2="${y(COST_TARGET)}"/></svg>
<div class="axis-l" aria-hidden="true"><span>6 days ago</span><span>Today (dashed line: target ${COST_TARGET})</span></div>${legend}`;
  const cell = (v) => `<td>${v === null || v === undefined ? 'Data unavailable' : fmt(v)}</td>`;
  const roleCols = anySplit ? STACK.map((name) => `<th scope="col">${name}</th>`).join('') : '';
  const rows = cost.series.map((d) => `<tr><td>${d.day}</td>${!d.copilot && d.units === 0 ? '<td>No usage recorded</td>' : cell(value(d))}${anySplit ? STACK.map((name) =>
    cell(value(d) === null ? null : rolesOf(d)[name] ? rolesOf(d)[name].unitsPerMerge : !split(d) ? null : 0)).join('') : ''}</tr>`).join('');
  return card(`${head}${old ? staleBadge({ stale_since: cost.generatedAt }) : ''}<p class="sub">${shareLine}</p>${attributionNote}
${roles ? `<table aria-label="Units per merge by role"><thead><tr><th scope="col">Role</th><th scope="col">Units per merge</th><th scope="col">Units today</th></tr></thead><tbody>${roles}</tbody></table>` : ''}
${chart}<details><summary>View as a table</summary><table><caption>Units per merge, last 7 days (Pacific days)</caption>
<thead><tr><th scope="col">Date</th><th scope="col">Units per merge</th>${roleCols}</tr></thead><tbody>${rows}</tbody></table></details>
<p class="sub">${cp ? 'Copilot CLI usage units over all merges of both repos; not AI credits. Gaps mean no merges or no usage data, not zero fleet cost.'
  : 'Claude Code and Codex model-call units (Opus 15, others 1) over all merges of both repos; not Copilot credits. Gaps mean no merges or no usage data, not zero fleet cost.'}${old ? '' : ` Updated ${pacific(cost.generatedAt)}.`}</p>`);
}
