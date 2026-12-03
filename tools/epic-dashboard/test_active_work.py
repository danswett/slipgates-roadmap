import json
import unittest
from datetime import datetime
from unittest.mock import Mock
from active_work import collect_active, scrub
from repo_dashboard import owner_role, body_blockers

AT = "2026-12-03T19:00:00+00:00"


class ActiveWorkTests(unittest.TestCase):
    def setUp(self):
        refs = {"nodes": [{"number": 2, "repository": {"nameWithOwner": "danswett/agent-bridge"}},
                          {"number": 3, "repository": {"nameWithOwner": "private/repo"}}]}
        self.pr = dict(number=4, title="Fix VM6", isDraft=False, updatedAt=AT, mergeable="CONFLICTING",
                       mergeStateStatus="DIRTY", autoMergeRequest=None, labels={"nodes": [{"name": "hold"}]},
                       body="Clears it: Owner\nBlocked by #2: approve VM6", commits={"nodes": []},
                       closingIssuesReferences=refs)
        def page(nodes, total):
            return dict(nodes=nodes, issueCount=total, pageInfo={"hasNextPage": total > len(nodes)})
        self.answer = {"data": {"open": page([self.pr], 201), "landed": page([dict(self.pr, mergedAt=AT)], 101),
                                "owner": page([dict(number=5, title="VM7 decision", updatedAt=AT)], 51)}}
        self.run = Mock(side_effect=lambda *args: json.dumps(self.answer))

    def collect(self, now=AT, previous=None):
        return collect_active(self.run, [{"number": 1, "children": [{"number": 2}]},
                                        {"number": 3, "children": []}], owner_role, body_blockers,
                              previous, datetime.fromisoformat(now))

    def test_one_query_scrubs_and_keeps_only_safe_status_and_group_fields(self):
        result = self.collect()
        self.assertEqual(1, self.run.call_count)
        query = self.run.call_args.args[-1]
        for field in ("open:search", "landed:search", "owner:search", "rateLimit{cost remaining}", "first:100", "first:50"):
            self.assertIn(field, query)
        self.assertEqual(query.count("{"), query.count("}"))
        pr = result["open"]["prs"][0]
        self.assertEqual(([1], True, True, "approve [redacted]"), (pr["epics"], pr["conflict"], pr["held"], pr["ownerReason"]))
        self.assertTrue(result["open"]["truncated"])
        self.assertEqual(201, result["open"]["total"])
        self.assertTrue(result["ownerTruncated"])
        for forbidden in ("body", "closingIssuesReferences", "autoMergeRequest", "VM6", "VM7"):
            self.assertNotIn(forbidden, json.dumps(result))
        self.pr.update(body="", labels={"nodes": [{"name": "needs-owner"}]})
        self.assertEqual("Needs owner", self.collect()["open"]["prs"][0]["ownerReason"])
        self.assertEqual("[redacted] " * 4 + "[redacted]", scrub("agent_bridge_abcdef 0123456789abcdef 0123456789abcdef0123456789abcdef DSWETT-DEV-VM6 VM7"))

    def test_pacific_midnight_uses_offset_at_midnight_on_dst_days(self):
        for now, expected in [("2026-03-08T19:00:00+00:00", "2026-03-08T08:00:00+00:00"),
                              ("2026-11-01T20:00:00+00:00", "2026-11-01T07:00:00+00:00"),
                              ("2026-12-04T07:59:00+00:00", "2026-12-03T08:00:00+00:00")]:
            self.assertEqual(expected, self.collect(now)["landed"]["since"])

    def test_scrub_happens_before_reason_cap_even_across_token_boundary(self):
        self.pr["body"] = "Clears it: Owner\nBlocked by #2: " + "x" * 60 + " 0123456789abcdef0123456789abcdef"
        self.assertEqual("x" * 60 + " [redacted]", self.collect()["open"]["prs"][0]["ownerReason"])

    def test_failure_retains_only_valid_previous_with_original_stale_time(self):
        previous = self.collect()
        self.run.side_effect = OSError("not public")
        carried = self.collect(previous=previous)
        self.assertEqual(AT, carried["stale_since"])
        self.assertEqual(carried, self.collect(previous=carried))
        for bad in [None, dict(previous, body="PRIVATE"), dict(previous, open={}), dict(previous, collectedAt="bad")]:
            self.assertEqual({"error": "Active work read failed"}, self.collect(previous=bad))


if __name__ == "__main__":
    unittest.main()
