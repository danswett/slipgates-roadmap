const counts = ['open', 'draft', 'conflict', 'ciRed', 'ciRunning', 'inReview', 'armed', 'stalled'];
const keys = ['schema', 'generatedAt', ...counts];
export function validateFleetInflight(v, now = Date.now()) {
  const invalid = () => { console.error('Private fleet work: counts unavailable.'); return undefined; };
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== keys.length ||
    keys.some(k => !Object.hasOwn(v, k)) || v.schema !== 1 ||
    counts.some(k => !Number.isInteger(v[k]) || v[k] < 0 || v[k] > 100000)) return invalid();
  const at = typeof v.generatedAt === 'string' ? Date.parse(v.generatedAt) : NaN;
  if (!Number.isFinite(at) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(v.generatedAt) ||
    new Date(at).toISOString().slice(0, 19) !== v.generatedAt.slice(0, 19) ||
    now - at < -60000 || now - at > 7200000 ||
    v.conflict + v.ciRed + v.ciRunning + v.inReview + v.armed !== v.open - v.draft || v.stalled > v.open) return invalid();
  return v;
}
export function renderFleetInflight(v) {
  const heading = '<section class="card"><h2>Private slipgates-fleet work (counts only)</h2>';
  if (!v) return `${heading}<p class="none">Private fleet work: counts unavailable</p></section>`;
  const at = v.generatedAt.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short',
    day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(v.generatedAt));
  return `${heading}<p>${v.open} open &middot; ${v.draft} draft &middot; ${v.stalled} stalled</p>` +
    `<p>${v.conflict} merge conflict &middot; ${v.ciRed} CI red &middot; ${v.ciRunning} CI running &middot; ${v.inReview} in review &middot; ${v.armed} armed</p>` +
    `<div class="sub">Updated <time data-live-counts-age datetime="${at}">${time} PT</time></div></section>`;
}
