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
