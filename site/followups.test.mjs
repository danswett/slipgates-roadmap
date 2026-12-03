import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { renderFollowups } from './followups.mjs';

test('debt shows item counts, recent items and oldest age, with explicit rolling-item semantics', () => {
  const html = renderFollowups({ openItems: 365, openedLast7Days: 300, oldestDays: 19 });
  assert.match(html, />365<small>open follow-up items/);
  assert.match(html, /300 opened in the last 7 days; oldest 19 days/);
  assert.match(html, /Not included in planned completion/);
  assert.match(html, /containing issue creation time/);
  assert.doesNotMatch(html, /%|progressbar/);
  assert.match(renderFollowups({ openItems: 0, openedLast7Days: 0, oldestDays: null }), /no open follow-ups/);
});

test('missing or inconsistent debt stays unavailable, not zero', () => {
  for (const data of [undefined, {}, { openItems: 1, openedLast7Days: 2, oldestDays: 0 },
    { openItems: 0, openedLast7Days: 0, oldestDays: 0 },
    { openItems: 1, openedLast7Days: 0, oldestDays: null },
    { openItems: '365', openedLast7Days: 0, oldestDays: -1 }]) {
    assert.match(renderFollowups(data), /Data unavailable/);
    assert.doesNotMatch(renderFollowups(data), /class="stat/);
  }
});

test('only epic slices drive page percentages and bars; debt retains the roadmap freshness badge', () => {
  const dir = mkdtempSync(join(tmpdir(), 'roadmap-planned-'));
  try {
    const data = join(dir, 'roadmap.json'), out = join(dir, 'out');
    const updatedAt = new Date(Date.now() - 60000).toISOString();
    const epic = { number: 1, title: 'Planned', closed: 3, open: 1, priority_order: 1,
      open_prs: 0, merged_last_24h: 0, blockers: [] };
    for (const [epics, followups] of [[[epic], { openItems: 365, openedLast7Days: 300, oldestDays: 19 }], [[], undefined]]) {
      writeFileSync(data, JSON.stringify({ updatedAt, epics, stats: { 'danswett/agent-bridge': {
        issues: { counts: { total: 100, resolved: 44 } }, followups } } }));
      const run = spawnSync(process.execPath, ['site/build.mjs', data, out], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      const html = readFileSync(join(out, 'index.html'), 'utf8');
      assert.doesNotMatch(html, /44%|aria-label="Issues resolved"/);
      const debt = html.split('<h2>Follow-up debt</h2>')[1].split('<h2>People at work</h2>')[0];
      if (epics.length) {
        assert.match(html, /75%/);
        assert.match(html, /3 of 4 planned slices done/);
        assert.match(debt, new RegExp(`data-input-generated-at="${updatedAt}"`));
        assert.match(debt, /365<small>/);
      } else {
        assert.match(html, /No slices planned/);
        assert.doesNotMatch(html, /role="progressbar"|class="big num">0%/);
        assert.match(debt, /Data unavailable/);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
