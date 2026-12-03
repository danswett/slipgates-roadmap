import { staleBadge } from './stale.mjs';
export const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const issue = n => `https://github.com/danswett/agent-bridge/issues/${n}`;
export const pull = n => `https://github.com/danswett/agent-bridge/pull/${n}`;
const keys = (v, required, optional = []) => v && typeof v === 'object' && !Array.isArray(v) &&
  required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => [...required, ...optional].includes(k));
const integer = n => Number.isSafeInteger(n) && n >= 0;
const id = n => integer(n) && n > 0;
const text = v => typeof v === 'string';
const time = v => text(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(v) && Number.isFinite(Date.parse(v));
export function validateActiveWork(v) {
  const base = (p, opened) => keys(p, ['number', 'title', 'epics', ...(opened ? ['isDraft', 'updatedAt', 'ci', 'conflict', 'armed', 'held', 'ownerReason'] : ['mergedAt'])]) &&
    id(p.number) && text(p.title) && Array.isArray(p.epics) && p.epics.every(id) && time(opened ? p.updatedAt : p.mergedAt) &&
    (!opened || ['isDraft', 'conflict', 'armed', 'held'].every(k => typeof p[k] === 'boolean') &&
      [null, 'SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED'].includes(p.ci) && (p.ownerReason === null || text(p.ownerReason) && p.ownerReason.length <= 80));
  const page = (p, opened) => keys(p, ['total', 'truncated', 'prs', ...(opened ? [] : ['since'])]) && integer(p.total) &&
    typeof p.truncated === 'boolean' && Array.isArray(p.prs) && p.prs.length <= 100 && p.total >= p.prs.length &&
    (opened || time(p.since)) && p.prs.every(pr => base(pr, opened));
  return keys(v, ['collectedAt', 'open', 'landed', 'ownerIssues', 'ownerTotal', 'ownerTruncated'], ['stale_since']) &&
    time(v.collectedAt) && (v.stale_since === undefined || time(v.stale_since)) && page(v.open, true) && page(v.landed, false) &&
    integer(v.ownerTotal) && typeof v.ownerTruncated === 'boolean' && Array.isArray(v.ownerIssues) &&
    v.ownerIssues.length <= 50 && v.ownerTotal >= v.ownerIssues.length && v.ownerIssues.every(i =>
      keys(i, ['number', 'title', 'updatedAt']) && id(i.number) && text(i.title) && time(i.updatedAt)) ? v : null;
}
export const activeBadge = v => staleBadge(v);
const link = (n, title, pr = false) => `<a href="${pr ? pull(n) : issue(n)}">#${n} ${escape(title)}</a>`;
export function renderNeedsYou(value, epics = []) {
  const v = validateActiveWork(value), rows = new Map();
  for (const e of epics) {
    const children = e.blockedChildren ?? [];
    const own = (e.blockerDetails ?? []).filter(b => !children.some(c => c.blockers.some(other =>
      ['number', 'title', 'reason', 'clearsIt'].every(k => b[k] === other[k]))));
    for (const c of [{ ...e, blockers: own }, ...children]) for (const b of c.blockers) {
      if ((b.clearsIt ?? c.clearsIt) !== 'Owner') continue;
      const key = `${c.number}|${b.title === 'private item' ? 'private' : b.number}|${b.reason}`;
      rows.set(key, `<li>${link(c.number, c.title)} &mdash; ${b.title === 'private item' ? 'private item' :
        id(b.number) ? link(b.number, b.title) : 'No blocker recorded'}: ${escape(b.reason)}</li>`);
    }
  }
  if (v) {
    for (const p of v.open.prs.filter(p => p.ownerReason !== null)) rows.set(`pr${p.number}`, `<li>${link(p.number, p.title, true)} &mdash; ${escape(p.ownerReason)}</li>`);
    for (const i of v.ownerIssues) rows.set(`issue${i.number}`, `<li>${link(i.number, i.title)} &mdash; Needs owner</li>`);
  }
  const items = [...rows.values()], rest = items.length > 5 ? `<details><summary>Show all ${items.length}</summary><ul>${items.slice(5).join('')}</ul></details>` : '';
  return `<section class="card active-work" data-active-needs aria-labelledby="h-owner"><h2 id="h-owner">Needs you</h2>${v ? activeBadge(v) : '<p class="none">Data unavailable</p>'}` +
    `${items.length ? `<ul>${items.slice(0, 5).join('')}</ul>${rest}` : v ? '<p class="none">Nothing needs you right now.</p>' : ''}` +
    `${v?.open.truncated ? `<p>Showing ${v.open.prs.length} of ${v.open.total} open PRs</p>` : ''}` +
    `${v?.ownerTruncated ? `<p>Showing ${v.ownerIssues.length} of ${v.ownerTotal} owner issues</p>` : ''}</section>`;
}
export const pacificDay = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles',
  year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
export const primary = p => p.conflict ? 'Merge conflict' : ['FAILURE', 'ERROR'].includes(p.ci) ? 'CI red' :
  p.armed ? 'Armed' : !p.ci || ['PENDING', 'EXPECTED'].includes(p.ci) ? 'CI running' : 'In review';
export const stalled = (p, now) => !p.armed && now - Date.parse(p.updatedAt) >= 7200000;
export const visiblePR = (p, now) => !p.isDraft || now - Date.parse(p.updatedAt) < 86400000;
export function age(at, now) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60000));
  return `updated ${minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`} ago`;
}
const chip = label => `<span class="chip work-chip${['Merge conflict', 'CI red', 'Stalled', 'Held'].includes(label) ? ' blocked' : ''}">${label}</span>`;
const sortRank = (p, now) => ['Merge conflict', 'CI red'].includes(primary(p)) ? ['Merge conflict', 'CI red'].indexOf(primary(p)) :
  stalled(p, now) ? 2 : { 'CI running': 3, 'In review': 4, Armed: 5 }[primary(p)];
function seedEpics(epics) {
  const owner = (items = [], inherited) => items.filter(b => (b.clearsIt ?? inherited) === 'Owner').map(b => ({
    number: b.title === 'private item' ? null : b.number, title: b.title,
    reason: b.title === 'private item' ? 'private item' : b.reason, clearsIt: 'Owner' }));
  return epics.map(e => ({ number: e.number, title: e.title, priority_order: e.priority_order,
    closed: e.closed, open: e.open, open_prs: e.open_prs, merged_last_24h: e.merged_last_24h, blockers: [],
    blockerDetails: owner(e.blockerDetails, e.clearsIt), blockedChildren: (e.blockedChildren ?? []).map(c => ({
      number: c.number, title: c.title, clearsIt: 'Owner', blockers: owner(c.blockers, c.clearsIt),
    })).filter(c => c.blockers.length) }));
}
export function renderInFlight(value, epics = [], now = Date.now()) {
  const v = validateActiveWork(value), prs = v?.open.prs.filter(p => visiblePR(p, now)) ?? [];
  const ranked = [...epics].sort((a, b) => a.priority_order - b.priority_order || a.number - b.number);
  const known = new Set(ranked.map(e => e.number));
  const groups = [...ranked.map(e => ({ ...e, prs: prs.filter(p => p.epics.includes(e.number)) })),
    { number: null, prs: prs.filter(p => !p.epics.some(n => known.has(n))) }].filter(g => g.prs.length);
  const body = groups.map(g => {
    const counts = [...new Set(g.prs.map(primary))].map(s => `${g.prs.filter(p => primary(p) === s).length} ${s}`).join(' · ');
    const rows = [...g.prs].sort((a, b) => sortRank(a, now) - sortRank(b, now) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt)).map(p =>
      `<li>${link(p.number, p.title, true)}<div>${[primary(p), ...(p.isDraft ? ['Draft'] : []), ...(p.held ? ['Held'] : []), ...(stalled(p, now) ? ['Stalled'] : [])].map(chip).join('')}</div>` +
      `<div class="sub">${age(p.updatedAt, now)}</div></li>`).join('');
    return `<section data-epic="${g.number ?? 'unlinked'}"><h3>${g.number ? link(g.number, g.title) : 'Not linked to an epic'}</h3><p class="sub">${counts}</p><ul>${rows}</ul></section>`;
  }).join('');
  const seed = escape(JSON.stringify({ activeWork: v, epics: seedEpics(epics) }));
  return `<section class="card active-work flight" data-active-flight data-active-snapshot="${seed}"><details><summary>In flight${v ? ` (${prs.length})` : ''}</summary>${v ? activeBadge(v) : '<p class="none">Data unavailable</p>'}` +
    `${body || (v ? '<p class="none">Nothing in flight right now.</p>' : '')}${v?.open.truncated ? `<p>Showing ${v.open.prs.length} of ${v.open.total} open PRs</p>` : ''}</details></section>`;
}
export function renderLanded(value, epics = [], now = Date.now()) {
  const v = validateActiveWork(value), prs = v?.landed.prs.filter(p => Date.parse(p.mergedAt) <= now && pacificDay(p.mergedAt) === pacificDay(now)) ?? [];
  const rows = [...prs].sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt)).map(p => {
    const time = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(new Date(p.mergedAt));
    const groups = epics.filter(e => p.epics.includes(e.number)).map(e => link(e.number, e.title)).join(', ');
    return `<li>${time} PT &middot; ${link(p.number, p.title, true)} &middot; ${groups || 'Not linked to an epic'}</li>`;
  }).join('');
  return `<section class="card active-work" data-active-landed aria-labelledby="h-landed"><h2 id="h-landed">Landed today</h2>${v ? activeBadge(v) : '<p class="none">Data unavailable</p>'}` +
    `${rows ? `<ul>${rows}</ul>` : v ? '<p class="none">Nothing has landed yet today.</p>' : ''}` +
    `${v?.landed.truncated ? `<p>Showing ${v.landed.prs.length} of ${v.landed.total} collected merges</p>` : ''}</section>`;
}
