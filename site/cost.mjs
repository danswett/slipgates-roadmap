import { staleBadge } from './stale.mjs';
// Cost per merge tile: the public aggregate cost.json (units per merge, units by role, coordination share, 7 days).
// Aggregates only. Validated field by field; a bad or missing file is Data unavailable, an old one shows the shared Stale badge.
export const COST_TARGET = 300;
const STALE_AFTER = 3 * 3600000;
const ROLES = ['Lead', 'Chief', 'Builder', 'Reviewer', 'Other'];
const STACK = ['Builder', 'Reviewer', 'Chief', 'Lead', 'Other'];  // bottom to top, fixed; each role keeps one colour class (role-*) in style.css
const SERIES_KEYS = ['day', 'units', 'merges', 'unitsPerMerge', 'coordinationSharePct'];
const CREDIT_KEYS = ['aiCredits', 'aiCreditsPerMerge', 'copilotUnits', 'copilotMissingAicCalls', 'copilotVmsReporting'];
// A day's optional per-role split (files from before it carry none): each role exact, bounded and consistent with that day's merges.
const dayRoles = (d) => !Object.hasOwn(d, 'roles') || (d.roles && typeof d.roles === 'object' && !Array.isArray(d.roles) &&
  Object.entries(d.roles).every(([name, r]) => ROLES.includes(name) && roleValue(r, d.merges) &&
    orNull(num)(r.unitsPerMerge, 1e7) && (d.merges === null || consistent(r.units, d.merges, r.unitsPerMerge))));
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const whole = (n, high) => Number.isInteger(n) && n >= 0 && n <= high;
const num = (n, high) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= high;
const orNull = (check) => (n, high) => n === null || check(n, high);
const creditRate = (r, merges) => orNull(num)(r.aiCredits, 1e9) && orNull(num)(r.aiCreditsPerMerge, 1e9) &&
  (r.aiCredits === null ? r.aiCreditsPerMerge === null : consistent(r.aiCredits, merges, r.aiCreditsPerMerge));
const roleValue = (r, merges) => (exact(r, ['units', 'unitsPerMerge']) ||
  (exact(r, ['units', 'unitsPerMerge', 'aiCredits']) && orNull(num)(r.aiCredits, 1e9)) ||
  (exact(r, ['units', 'unitsPerMerge', 'aiCredits', 'aiCreditsPerMerge']) && creditRate(r, merges))) &&
  num(r.units, 1e9) && orNull(num)(r.unitsPerMerge, 1e7);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const consistent = (units, merges, ratio) => merges === null || merges === 0 ? ratio === null
  : ratio !== null && Math.abs(ratio - units / merges) <= 0.1;  // a ratio must follow from its own units and merges
const unavailable = (reason) => { console.error(`Cost unavailable: ${reason}`); return undefined; };

export function validateCost(value, now = Date.now()) {
  const top = ['schema', 'generatedAt', 'day', 'units', 'merges', 'unitsPerMerge', 'coordinationSharePct', 'roles', 'series'];
  const credits = value && Object.hasOwn(value, 'aiCredits');
  if (!exact(value, credits ? [...top, ...CREDIT_KEYS] : top) || value.schema !== 1 || !isDay(value.day) || !num(value.units, 1e9) ||
    !orNull(whole)(value.merges, 1e6) || !orNull(num)(value.unitsPerMerge, 1e7) || !orNull(num)(value.coordinationSharePct, 100))
    return unavailable('invalid schema');
  if (!consistent(value.units, value.merges, value.unitsPerMerge)) return unavailable('inconsistent ratio');
  if (credits && (!orNull(num)(value.aiCredits, 1e9) || !orNull(num)(value.aiCreditsPerMerge, 1e9) ||
    !num(value.copilotUnits, 1e9) || !whole(value.copilotMissingAicCalls, 1e9) || !whole(value.copilotVmsReporting, 1000) ||
    (value.aiCredits !== null && !consistent(value.aiCredits, value.merges, value.aiCreditsPerMerge)) ||
    (value.aiCredits === null && value.aiCreditsPerMerge !== null))) return unavailable('invalid AI credits');
  if (typeof value.generatedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value.generatedAt) ||
    !Number.isFinite(Date.parse(value.generatedAt)) || Date.parse(value.generatedAt) - now > 60000) return unavailable('invalid timestamp');
  if (!value.roles || typeof value.roles !== 'object' || Array.isArray(value.roles) ||
    !Object.entries(value.roles).every(([name, r]) => ROLES.includes(name) && roleValue(r, value.merges))) return unavailable('invalid roles');
  if (!Array.isArray(value.series) || value.series.length !== 7 ||
    !value.series.every((d) => exact(d, [...SERIES_KEYS, ...(d && Object.hasOwn(d, 'roles') ? ['roles'] : []),
      ...(d && Object.hasOwn(d, 'aiCredits') ? ['aiCredits', 'aiCreditsPerMerge'] : [])]) &&
      (!Object.hasOwn(d, 'aiCredits') || creditRate(d, d.merges)) && dayRoles(d) && isDay(d.day) &&
      orNull(num)(d.units, 1e9) && orNull(whole)(d.merges, 1e6) && orNull(num)(d.unitsPerMerge, 1e7) && orNull(num)(d.coordinationSharePct, 100)))
    return unavailable('invalid series');
  const days = value.series.map((d) => d.day);
  if (days.some((d, i) => i && d <= days[i - 1]) || days[6] !== value.day ||
    !value.series.every((d) => d.units === null ? d.merges === null && d.unitsPerMerge === null : consistent(d.units, d.merges, d.unitsPerMerge)))
    return unavailable('series out of order or inconsistent');
  return value;
}

const card = (body) => `<section class="card cost" aria-labelledby="h-cost"><h2 id="h-cost">Cost per merge</h2>${body}</section>`;
const fmt = (n) => Number(n.toFixed(1)).toString();

export function renderCostTile(cost, now = Date.now()) {
  if (!cost) return card('<p class="none">Data unavailable</p>');
  const ratio = cost.unitsPerMerge;
  const old = now - Date.parse(cost.generatedAt) > STALE_AFTER;
  const shown = ratio === null ? null : Number(fmt(ratio));  // the verdict follows the number shown
  const verdict = ratio === null ? '' : shown > COST_TARGET ? ` (above the ${COST_TARGET} target)` : ` (within the ${COST_TARGET} target)`;
  const head = ratio === null ? '<div class="none">Data unavailable</div>'
    : `<div class="stat num">${fmt(ratio)}<small>units per merge ${old ? `on ${cost.day}` : 'today'}, target ${COST_TARGET}${verdict}</small></div>`;
  const roles = ['Lead', 'Chief', 'Builder', 'Reviewer'].filter((name) => cost.roles[name]).map((name) => {
    const r = cost.roles[name];
    const credits = Object.hasOwn(cost, 'aiCredits') ? `<td>${r.aiCreditsPerMerge == null ? 'Data unavailable' : fmt(r.aiCreditsPerMerge)}</td>
<td>${r.aiCredits == null ? 'Data unavailable' : fmt(r.aiCredits)}</td>` : '';
    return `<tr><th scope="row">${name}</th><td>${r.unitsPerMerge === null ? 'Data unavailable' : fmt(r.unitsPerMerge)}</td><td>${r.units}</td>${credits}</tr>`;
  }).join('');
  const share = cost.coordinationSharePct === null ? 'Data unavailable' : `${fmt(cost.coordinationSharePct)}%`;
  const max = Math.max(COST_TARGET * 1.25, ...cost.series.map((d) => d.unitsPerMerge ?? 0));
  const y = (v) => (112 - v / max * 100).toFixed(1);
  const split = (d) => d.roles && Object.keys(d.roles).length && Object.values(d.roles).every((r) => r.unitsPerMerge !== null);
  const bars = cost.series.map((d, i) => {
    if (d.unitsPerMerge === null) return '';
    const x = (8 + i * 78).toFixed(0), today = i === 6 ? ' today' : '';
    if (!split(d)) return `<rect class="cost-bar${today}" x="${x}" width="60" y="${y(d.unitsPerMerge)}" height="${(112 - y(d.unitsPerMerge)).toFixed(1)}"/>`;
    let base = 0;  // a card-coloured outline separates segments, so colour is never the only cue
    const segs = STACK.filter((name) => d.roles[name]?.unitsPerMerge > 0).map((name) => {
      const top = base + d.roles[name].unitsPerMerge, h = y(base) - y(top);
      const out = `<rect class="cost-seg role-${name.toLowerCase()}" x="${x}" width="60" y="${y(top)}" height="${h.toFixed(1)}"><title>${name}: ${fmt(d.roles[name].unitsPerMerge)}</title></rect>`;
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
  const rows = cost.series.map((d) => `<tr><td>${d.day}</td>${cell(d.unitsPerMerge)}${anySplit ? STACK.map((name) =>
    cell(d.roles?.[name] ? d.roles[name].unitsPerMerge : d.unitsPerMerge === null || !split(d) ? null : 0)).join('') : ''}</tr>`).join('');
  const credits = Object.hasOwn(cost, 'aiCredits');
  const creditSeries = credits ? `<details><summary>AI-credit history</summary><table>
<caption>Copilot AI credits per merge, last 7 days (Pacific days)</caption><thead><tr><th scope="col">Date</th>
<th scope="col">AI credits per merge</th>${ROLES.map((name) => `<th scope="col">${name}</th>`).join('')}</tr></thead>
<tbody>${cost.series.map((d) => `<tr><td>${d.day}</td>${cell(d.aiCreditsPerMerge)}${ROLES.map((name) =>
    cell(d.roles?.[name]?.aiCreditsPerMerge)).join('')}</tr>`).join('')}</tbody></table></details>` : '';
  const aic = credits ? `<p class="sub">Copilot AI credits: ${cost.aiCredits === null ? 'Data unavailable' : fmt(cost.aiCredits)} total;
${cost.aiCreditsPerMerge === null ? 'Data unavailable' : fmt(cost.aiCreditsPerMerge)} per merge.
Reported by ${cost.copilotVmsReporting} VMs; ${cost.copilotMissingAicCalls} calls lack credits. AI credits are separate from the 300 call-unit target.</p>` : '';
  const basis = credits ? 'Claude Code/Codex call units (Opus 15, others 1) plus Copilot recorded request units; no fixed AI-credit conversion'
    : 'Claude Code and Codex units (Opus 15, others 1)';
  return card(`${head}${old ? staleBadge({ stale_since: cost.generatedAt }) : ''}<p class="sub">Of all units, the coordination (Lead and Chief) share is ${share}.</p>
${aic}<table aria-label="Units per merge by role"><thead><tr><th scope="col">Role</th><th scope="col">Units per merge</th><th scope="col">Units today</th>${credits ? '<th scope="col">Copilot AI credits per merge</th><th scope="col">Copilot AI credits</th>' : ''}</tr></thead><tbody>${roles}</tbody></table>
${chart}<details><summary>View as a table</summary><table><caption>Units per merge, last 7 days (Pacific days)</caption>
<thead><tr><th scope="col">Date</th><th scope="col">Units per merge</th>${roleCols}</tr></thead><tbody>${rows}</tbody></table></details>
${creditSeries}<p class="sub">${basis} over all merges of both repos.${old ? '' : ` Updated ${cost.generatedAt}.`}</p>`);
}
