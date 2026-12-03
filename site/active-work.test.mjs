import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateActiveWork, renderNeedsYou } from './active-work.mjs';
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
  assert.match(renderNeedsYou(sample()), /Nothing needs you right now/);
  assert.match(renderNeedsYou(), /Data unavailable/);
  assert.match(renderNeedsYou({ ...value, stale_since: at }), /stale-badge.*Stale.* PT/);
  value.ownerIssues = Array.from({ length: 7 }, (_, i) => ({ number: i + 20, title: 'Decision', updatedAt: at })); value.ownerTotal = 51; value.ownerTruncated = true;
  assert.match(renderNeedsYou(value), /Show all 8/);
  assert.match(renderNeedsYou(value), /Showing 7 of 51 owner issues/);
});
