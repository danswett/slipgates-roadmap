import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validRoadmap, applyRoadmap, updateLiveAge } from './live-public.mjs';
import { refreshLivePublic } from './live-counts.mjs';
import { publishLive } from '../tools/publish-live.mjs';

const value = () => ({ updatedAt: new Date().toISOString(), epics: [], stats: {} });
test('public refresh validates before changing any tile and never uses fetch time as source time', async t => {
  const logs = []; t.mock.method(console, 'error', line => logs.push(line));
  const time = { dateTime: new Date(Date.now() - 120000).toISOString(), textContent: '' };
  const badge = { dataset: { inputGeneratedAt: new Date(Date.now() - 2700001).toISOString() }, hidden: true };
  const root = { querySelector: () => time, querySelectorAll: selector => selector.includes('data-input') ? [badge] : [] };
  updateLiveAge(root); assert.match(time.textContent, /2 min ago .* PT/);
  assert.equal(badge.hidden, false, 'public badges age even when subsequent reads fail');
  const old = time.dateTime;
  for (const bad of [{ ...value(), error: '' }, { ...value(), updatedAt: 'bad' },
    { ...value(), updatedAt: new Date(Date.now() + 120000).toISOString() },
    { ...value(), epics: [{ title: '<script>canary</script>' }] }]) {
    assert.ok(!validRoadmap(bad)); assert.throws(() => applyRoadmap(root, bad));
    await refreshLivePublic(root, async (url, options) => {
      assert.match(url, /\/live-data\/roadmap.json\?t=\d+$/); assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(bad));
    });
    assert.equal(time.dateTime, old);
  }
  assert.ok(logs.every(line => !line.includes('canary')));
});
test('data-only publication creates or updates just the live branch with no deployment', async () => {
  for (const exists of [false, true]) {
    const calls = [], payload = value();
    await publishLive(payload, async (url, options) => {
      calls.push({ url, ...options });
      if (options.method === 'GET') return new Response(exists ? '{"sha":"old"}' : '{}', { status: exists ? 200 : 404 });
      return new Response('{}');
    }, { GITHUB_REPOSITORY: 'fixture/roadmap', GITHUB_SHA: 'base', GH_TOKEN: 'unit-test-placeholder' });
    const write = JSON.parse(calls.at(-1).body);
    assert.equal(write.branch, 'live-data'); assert.equal(write.sha, exists ? 'old' : undefined);
    assert.deepEqual(JSON.parse(Buffer.from(write.content, 'base64')), payload);
    assert.equal(calls.filter(call => call.method === 'POST').length, exists ? 0 : 1);
    assert.ok(calls.every(call => !/dispatch|pages/.test(call.url)));
  }
  await assert.rejects(publishLive({ ...value(), updatedAt: new Date(Date.now() - 2700001).toISOString() }), /expired/);
  await assert.rejects(publishLive(value(), async () => new Response('{}', { status: 403 }),
    { GITHUB_REPOSITORY: 'fixture/roadmap' }), /403/);
});
