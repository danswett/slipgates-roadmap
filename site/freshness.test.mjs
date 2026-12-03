import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AGE, isFresh, inputTimes, staleInputs, inputBadge } from './freshness.mjs';
import { monitor } from '../tools/check-freshness.mjs';
import { updatePeopleFreshness } from './people-freshness.mjs';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const now = Date.parse('2026-12-02T16:30:00Z'), at = new Date(now).toISOString();
const manifest = () => ({ schema: 1, inputs: Object.fromEntries(Object.keys(inputTimes()).map(key => [key, at])) });
test('a separately scheduled monitor checks the deployed manifest even if Pages fails', () => {
  const pages = readFileSync('.github/workflows/pages.yml', 'utf8');
  const check = readFileSync('.github/workflows/freshness.yml', 'utf8');
  assert.match(pages, /build\.mjs data\/roadmap\.json _site --require-data/);
  assert.match(pages, /freshness:\s+needs: deploy\s+if: always\(\)/);
  assert.match(pages, /actions\/artifacts\?name=roadmap-data-good&per_page=100/);
  assert.match(pages, /\.workflow_run.head_branch == "main"/);
  assert.match(pages, /\.workflow_run.head_repository_id == \.workflow_run.repository_id/);
  assert.match(check, /cron: '11,26,41,56 \* \* \* \*'/);
  assert.match(check, /issues: write/);
  assert.match(check, /run: node tools\/check-freshness\.mjs/);
});
test('the actual data-upload gate rejects error/missing stats, preserving the older good artifact', () => {
  const pages = readFileSync('.github/workflows/pages.yml', 'utf8');
  const code = pages.match(/python -c "(import json;[^"\r\n]+)"/)[1];
  const dir = mkdtempSync(join(tmpdir(), 'roadmap-upload-'));
  try {
    for (const [data, ok] of [[{ error: 'failed', stats: {} }, false], [{ epics: [] }, false], [{ stats: {} }, true]]) {
      writeFileSync(join(dir, 'roadmap.json'), JSON.stringify(data));
      const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', code], { cwd: dir });
      assert.equal(result.status === 0, ok);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('all published inputs use one inclusive 45-minute threshold, including open-page badges', () => {
  for (const [age, fresh] of [[-60001, false], [-60000, true], [MAX_AGE, true], [MAX_AGE + 1, false]]) {
    const time = new Date(now - age).toISOString(), badge = { dataset: { inputGeneratedAt: time } };
    assert.equal(isFresh(time, now), fresh);
    updatePeopleFreshness({ querySelectorAll: selector => selector === '[data-input-generated-at]' ? [badge] : [] }, now);
    assert.equal(badge.hidden, fresh);
    assert.equal(inputBadge(time, now).includes(' hidden'), fresh);
  }
  assert.deepEqual(staleInputs(manifest(), now), []);
  const data = manifest(); data.inputs.people = null; data.inputs.cost = new Date(now - MAX_AGE - 1).toISOString();
  assert.deepEqual(staleInputs(data, now), ['people', 'cost']);
  const times = inputTimes({ updatedAt: at, stats: { 'danswett/agent-bridge': { commits: { stale_since: 'old' } } } });
  assert.equal(times.commits, 'old');
  assert.equal(times.merges, null);
});
test('the cost heading gains one age-aware badge without duplicating an existing stale warning', () => {
  let inserted;
  const heading = { insertAdjacentHTML: (_where, html) => { inserted = html; } };
  const cost = { dataset: { costGeneratedAt: at }, querySelector: selector => selector === '#h-cost' ? heading : inserted };
  const root = { querySelectorAll: () => [], querySelector: () => cost };
  updatePeopleFreshness(root, now + MAX_AGE + 1);
  assert.match(inserted, /role="status">Stale/);
  const first = inserted;
  updatePeopleFreshness(root, now);
  assert.equal(inserted, first, 'do not insert a duplicate badge');
});
test('the monitor creates, updates, closes and reopens one issue, failing stale runs without comments', async () => {
  let issue, writes = [], data = manifest(), broken = false;
  const request = async () => { if (broken) throw new Error('offline'); return new Response(JSON.stringify(data)); };
  const gh = (args, body) => {
    if (!body) return [issue ? [issue] : []];
    writes.push({ args, body });
    issue = { number: 12, state: 'open', ...issue, ...body };
    return issue;
  };
  assert.equal(await monitor(request, gh, 'fixture/roadmap', now), 0);
  data.inputs.people = null;
  assert.equal(await monitor(request, gh, 'fixture/roadmap', now), 1);
  assert.equal(issue.title, 'Roadmap data stale');
  assert.equal(writes.length, 1);
  assert.equal(await monitor(request, gh, 'fixture/roadmap', now), 1);
  assert.equal(writes.length, 1, 'unchanged stale issue is not rewritten');
  data.inputs.cost = null;
  await monitor(request, gh, 'fixture/roadmap', now);
  assert.equal(writes.at(-1).args[2], 'PATCH');
  data = manifest();
  assert.equal(await monitor(request, gh, 'fixture/roadmap', now), 0);
  assert.equal(issue.state, 'closed');
  broken = true;
  assert.equal(await monitor(request, gh, 'fixture/roadmap', now), 1);
  assert.equal(issue.state, 'open');
  assert.equal(writes.filter(w => w.args[2] === 'POST').length, 1);
  assert.ok(writes.every(w => !w.args.join(' ').includes('comments')));
});
