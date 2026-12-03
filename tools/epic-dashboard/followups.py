"""Follow-up debt is separate from the planned epic/sub-issue tree."""
import re
from datetime import datetime, timedelta

PREFIX = re.compile(r"^follow-ups?\b", re.IGNORECASE)
TASK = re.compile(r"^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+", re.MULTILINE)


def is_followup(issue):
    return bool(PREFIX.match(issue.get("title", "")))


def summarize_followups(issues, now):
    total, recent, oldest = 0, 0, None
    for issue in issues:
        if not is_followup(issue):
            continue
        tasks = TASK.findall(issue["body"] or "")
        items = tasks.count(" ") if tasks else 1
        if not items:
            continue
        created = datetime.fromisoformat(issue["createdAt"].replace("Z", "+00:00"))
        age = now - created
        if age < timedelta(minutes=-5):
            raise ValueError("Future follow-up creation time")
        age = max(age, timedelta(0))  # Issues may be created while the paginated read is in flight.
        total += items
        recent += items if age <= timedelta(days=7) else 0
        oldest = max(oldest or 0, age.days)
    return {"openItems": total, "openedLast7Days": recent, "oldestDays": oldest}
