import { isFresh } from './freshness.mjs';
export function updatePeopleFreshness(root, now = Date.now()) {
  for (const time of root.querySelectorAll('[data-people-generated-at]')) {
    const badge = time.parentElement.querySelector('[data-people-stale]');
    if (!badge) continue;
    badge.hidden = isFresh(time.dateTime, now);
  }
  for (const badge of root.querySelectorAll('[data-input-generated-at]'))
    badge.hidden = isFresh(badge.dataset?.inputGeneratedAt, now);
}
