export const MAX_AGE = 45 * 60000;
export function isFresh(at, now = Date.now()) {
  const age = now - Date.parse(at);
  return typeof at === 'string' && Number.isFinite(age) && age >= -60000 && age <= MAX_AGE;
}
export function inputTimes(roadmap, fleet, people, cost) {
  const at = roadmap?.error ? null : roadmap?.updatedAt ?? null;
  const stats = roadmap?.stats?.['danswett/agent-bridge'];
  return { epics: at, ...Object.fromEntries(['commits', 'issues', 'merges', 'pull_requests', 'ci']
    .map(key => [key, stats?.[key] ? stats[key].stale_since ?? at : null])),
  fleet: fleet?.generatedAt ?? null, people: people?.generatedAt ?? null, cost: cost?.generatedAt ?? null };
}
export function staleInputs(manifest, now = Date.now()) {
  const keys = Object.keys(inputTimes());
  return keys.filter(key => manifest?.schema !== 1 || !isFresh(manifest?.inputs?.[key], now));
}
export function inputBadge(at, now = Date.now()) {
  const safe = typeof at === 'string' && /^[\dT:.Z+-]+$/.test(at) ? at : '';
  return `<span class="people-stale" data-input-generated-at="${safe}" role="status"${isFresh(at, now) ? ' hidden' : ''}>Stale</span>`;
}
