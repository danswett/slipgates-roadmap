import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateActiveWork, renderNeedsYou, primary, stalled, visiblePR, renderInFlight, renderLanded, age } from './active-work.mjs';
export const at = '2026-12-03T19:00:00Z';
export const pr = (fields = {}) => ({ number: 7, title: '<title>', isDraft: false, updatedAt: at,
  ci: null, conflict: false, armed: false, held: false, epics: [1], ownerReason: null, ...fields });
export const sample = () => ({ collectedAt: at, open: { total: 0, truncated: false, prs: [] },
  landed: { since: at, total: 0, truncated: false, prs: [] }, ownerIssues: [], ownerTotal: 0, ownerTruncated: false });
test('active schema rejects unknown/private keys and bad nested types', () => {
  const good = sample(); good.open = { total: 1, truncated: false, prs: [pr()] };
  assert.equal(validateActiveWork(good), good);
  for (const bad of [null, { error: 'failure' }, { ...good, author: 'private' }, { ...good, collectedAt: 1 },
    { ...good, ownerTotal: '1' }, { ...good, landed: { ...good.landed, since: 'bad' } }]) assert.equal(validateActiveWork(bad), null);
  for (const bad of [{ body: 'private' }, { number: -1 }, { isDraft: 1 }, { ci: 'SECRET' }, { epics: ['1'] }, { updatedAt: 'bad' }, { ownerReason: 'x'.repeat(81) }])
    assert.equal(validateActiveWork({ ...good, open: { ...good.open, prs: [pr(bad)] } }), null);
});
test('needs you escapes, deduplicates owner blockers and hides private links', () => {
  const b = { number: 88, title: 'private item', reason: '<approve>', clearsIt: 'Owner' };
  const epics = [{ number: 1, title: 'Epic', blockerDetails: [b], blockedChildren: [{ number: 2, title: '<child>', clearsIt: 'Owner', blockers: [b, b] }] }];
  const value = sample(); value.open = { total: 1, truncated: false, prs: [pr({ ownerReason: '<approve>' })] };
  value.ownerIssues = [{ number: 9, title: '<issue>', updatedAt: at }]; value.ownerTotal = 1;
  const html = renderNeedsYou(value, epics);
  assert.match(html, /\/issues\/2">#2 &lt;child&gt;/); assert.match(html, /\/pull\/7">#7 &lt;title&gt;/);
  assert.match(html, /\/issues\/9">#9 &lt;issue&gt;/); assert.match(html, /private item: &lt;approve&gt;/);
  assert.doesNotMatch(html, /issues\/88|#88|<approve>|<child>|\/issues\/1"/);
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.doesNotMatch(renderInFlight(value, epics), /&quot;number&quot;:88|<approve>/);
  assert.match(renderNeedsYou(sample()), /Nothing needs you right now/);
  assert.match(renderNeedsYou(), /Data unavailable/);
  assert.match(renderNeedsYou({ ...value, stale_since: at }), /stale-badge.*Stale.* PT/);
  value.ownerIssues = Array.from({ length: 7 }, (_, i) => ({ number: i + 20, title: 'Decision', updatedAt: at })); value.ownerTotal = 51; value.ownerTruncated = true;
  assert.match(renderNeedsYou(value), /Show all 8/);
  assert.match(renderNeedsYou(value), /Showing 7 of 51 owner issues/);
});
test('PR precedence, exact stalled/draft boundaries and elapsed age', () => {
  const now = Date.parse(at), old = new Date(now - 7200000).toISOString();
  for (const [fields, expected] of [[{ conflict: true, ci: 'FAILURE', armed: true }, 'Merge conflict'],
    [{ ci: 'ERROR', armed: true }, 'CI red'], [{ armed: true }, 'Armed'], [{}, 'CI running'],
    [{ ci: 'EXPECTED' }, 'CI running'], [{ ci: 'SUCCESS' }, 'In review']]) assert.equal(primary(pr(fields)), expected);
  assert.equal(stalled(pr({ updatedAt: old }), now), true);
  assert.equal(stalled(pr({ updatedAt: old }), now - 1), false);
  assert.equal(stalled(pr({ updatedAt: old, armed: true }), now), false);
  assert.equal(visiblePR(pr({ isDraft: true }), now + 86400000), false);
  assert.equal(visiblePR(pr({ isDraft: true }), now + 86399999), true);
  assert.equal(visiblePR(pr(), now + 86400000), true);
  assert.equal(age(at, now + 25 * 60000), 'updated 25 min ago');
  assert.equal(age(at, now + 3 * 3600000), 'updated 3 h ago');
  assert.equal(age(at, now + 2 * 86400000), 'updated 2 d ago');
});
test('in-flight grouping follows epic priority then unlinked; status ordering and drafts', () => {
  const v = sample(), now = Date.parse(at), old = new Date(now - 7200000).toISOString();
  v.open.prs = [pr({ number: 10, armed: true }), pr({ number: 11, ci: 'SUCCESS' }), pr({ number: 12 }),
    pr({ number: 13, ci: 'SUCCESS', updatedAt: old }), pr({ number: 14, ci: 'FAILURE' }),
    pr({ number: 15, conflict: true, held: true, isDraft: true }), pr({ number: 16, epics: [] }),
    pr({ number: 17, isDraft: true, updatedAt: new Date(now - 86400000).toISOString() })];
  v.open.total = v.open.prs.length; v.open.truncated = true;
  const html = renderInFlight(v, [{ number: 1, title: '<epic>', priority_order: 2 }], now);
  assert.deepEqual([...html.matchAll(/\/pull\/(\d+)"/g)].map(m => +m[1]), [15, 14, 13, 12, 11, 10, 16]);
  assert.match(html, /\/issues\/1">#1 &lt;epic&gt;/);
  for (const label of ['Draft', 'Held', 'Stalled', 'CI red', 'CI running', 'In review', 'Armed', 'Not linked to an epic', 'Showing 8 of 8']) assert.ok(html.includes(label));
  assert.match(renderInFlight(sample()), /Nothing in flight/); assert.match(renderInFlight(), /Data unavailable/);
  assert.doesNotMatch(renderInFlight(), /In flight \(0\)/);
});
test('landed uses view-time Pacific date across midnight, newest first', () => {
  const v = sample(); v.landed.prs = [{ number: 1, title: '<merge>', epics: [3], mergedAt: '2026-12-04T07:59:00Z' },
    { number: 2, title: 'Later', epics: [], mergedAt: '2026-12-04T08:01:00Z' }]; v.landed.total = 2;
  const before = renderLanded(v, [{ number: 3, title: '<epic>' }], Date.parse('2026-12-04T07:59:30Z'));
  assert.match(before, /11:59 PM PT.*\/pull\/1.*\/issues\/3/); assert.doesNotMatch(before, /\/pull\/2"/);
  const after = renderLanded(v, [], Date.parse('2026-12-04T09:00:00Z'));
  assert.match(after, /12:01 AM PT.*\/pull\/2/); assert.doesNotMatch(after, /\/pull\/1"/);
  assert.match(renderLanded(v, [], Date.parse('2026-12-05T09:00:00Z')), /Nothing has landed yet today/);
});
