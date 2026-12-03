export function renderFollowups(value) {
  const whole = (n) => Number.isSafeInteger(n) && n >= 0;
  if (!value || !whole(value.openItems) || !whole(value.openedLast7Days) ||
      value.openedLast7Days > value.openItems ||
      (value.openItems === 0 ? value.oldestDays !== null : !whole(value.oldestDays))) {
    console.error('Follow-up debt unavailable: missing or invalid counts.');
    return '<p class="none">Data unavailable</p>';
  }
  return `<div class="stat num">${value.openItems}<small>open follow-up items</small></div>` +
    `<div class="sub">${value.openedLast7Days} opened in the last 7 days; ${value.oldestDays === null ? 'no open follow-ups' : `oldest ${value.oldestDays} days`}.</div>` +
    '<p class="sub">Not included in planned completion. Checklist items count separately; ages and the 7-day window use the containing issue creation time.</p>';
}
