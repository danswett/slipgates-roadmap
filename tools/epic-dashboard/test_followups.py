import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from followups import is_followup, summarize_followups
from repo_dashboard import public_epics
from stats import collect

NOW = datetime(2026, 12, 3, tzinfo=timezone.utc)


def issue(title="Follow-up: review notes", days=1, body="Unstructured review notes"):
    return {"title": title, "body": body, "createdAt": (NOW - timedelta(days=days)).isoformat()}


class FollowupTests(unittest.TestCase):
    def test_existing_prefix_not_mentions_identifies_debt(self):
        for title in ("Follow-up: #4537 review notes", "follow-ups for an epic", "Follow-up from PR 18"):
            self.assertTrue(is_followup(issue(title)))
        for title in ("Planned work with a follow-up", "Follow-upstream implementation", "Epic: replies"):
            self.assertFalse(is_followup(issue(title)))

    def test_legacy_and_rolling_items_use_issue_age_and_exact_seven_day_window(self):
        issues = [issue(days=8), issue(days=7), issue(days=0),
                  issue("Follow-ups: rolling epic debt", 12, "- [ ] one\n- [x] done\n  * [ ] two"),
                  issue(body="- [X] all done"), issue("Planned slice", 100)]
        self.assertEqual({"openItems": 5, "openedLast7Days": 2, "oldestDays": 12},
                         summarize_followups(issues, NOW))
        self.assertEqual({"openItems": 0, "openedLast7Days": 0, "oldestDays": None},
                         summarize_followups([issue(body="- [x] done")], NOW))
        self.assertEqual({"openItems": 1, "openedLast7Days": 1, "oldestDays": 0},
                         summarize_followups([issue(days=-1 / 1440)], NOW))
        with self.assertRaisesRegex(ValueError, "Future"):
            summarize_followups([issue(days=-1)], NOW)

    def test_followups_never_enter_planned_epics_or_children(self):
        planned = {"number": 1, "title": "Planned epic", "children": [
            {"number": 2, "title": "Planned slice"},
            {"number": 3, "title": "Follow-up: review debt"},
            {"number": 4, "title": "Private", "repository": {"nameWithOwner": "private/repo"}}]}
        debt = {"number": 5, "title": "Follow-ups: area debt", "children": []}
        self.assertEqual([dict(planned, children=[planned["children"][0]])], public_epics([planned, debt]))

    def test_collection_reuses_first_page_and_fails_partial_debt_without_losing_totals(self):
        def run(*args):
            query = next((arg[6:] for arg in args if arg.startswith("query=")), "")
            if 'name:"slipgates-fleet"' in query:
                return json.dumps({"data": {"repository": {"isPrivate": True}}})
            data = {"isPrivate": False}
            if "resolved:issues" in query:
                data.update(open={"totalCount": 2, "nodes": [issue(days=8)],
                                  "pageInfo": {"hasNextPage": True, "endCursor": "next"}},
                            resolved={"totalCount": 4}, merged={"totalCount": 3})
            elif 'after:"next"' in query:
                if truncated:
                    raise ValueError("request budget exhausted")
                data["open"] = {"nodes": [issue(body="- [ ] a\n- [ ] b")],
                                "pageInfo": {"hasNextPage": False, "endCursor": None}}
            elif "isPrivate}" not in query:
                raise ValueError("unrelated source unavailable in this fixture")
            return json.dumps({"data": {"repository": data}})

        for truncated in (False, True):
            with patch("stats.summarize_followups", wraps=summarize_followups) as summarize:
                data = collect(run, NOW, budget=60)["danswett/agent-bridge"]
            self.assertEqual({"total": 6, "open": 2, "resolved": 4}, data["issues"]["counts"])
            if truncated:
                self.assertNotIn("followups", data)
                self.assertIn("request budget exhausted", " ".join(data["unavailable"]))
                summarize.assert_not_called()
            else:
                self.assertEqual({"openItems": 3, "openedLast7Days": 2, "oldestDays": 8}, data["followups"])
                self.assertEqual(2, len(summarize.call_args.args[0]))
