import json
import re
import tempfile
import subprocess
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import repo_dashboard as repo

ORDER = {"data": {"repository": {"issue": {"body": "", "lastEditedAt": "2026-12-03T19:00:00Z"}}}}


class RepositoryDashboardTests(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(Path(__file__).with_name("repository_fixture.json").read_text())
        self.addCleanup(patch.stopall)
        patch.object(repo, "collect_active", return_value={"error": "Active work read failed"}).start()

    def test_epics_children_and_unique_merges_feed_the_table_and_json(self):
        data, body = repo.generate(self.fixture, datetime.fromisoformat("2026-11-10T13:00:00+00:00"))
        empty, trust = data["epics"]
        self.assertEqual((750, 0, 0), (empty["number"], empty["closed"], empty["open"]))
        self.assertEqual((749, 2, 1, 1, 1, [209]),
                         (trust["number"], trust["closed"], trust["open"], trust["open_prs"],
                          trust["merged_last_24h"], trust["blockers"]))
        self.assertEqual([0] * 23 + [1], trust["merges_per_hour"])
        self.assertIn("Trust \\| safety", body)
        self.assertIn("| 2/3 | 1 | 1 | #209 |", body)
        self.fixture["priority_body"] = ""
        self.fixture["epics"][1]["labels"]["nodes"] = [{"name": "priority:P0"}]
        self.assertEqual(750, repo.generate(self.fixture)[0]["epics"][0]["number"])

    def test_unreadable_data_writes_visible_outputs_and_returns_normally(self):
        with tempfile.TemporaryDirectory() as directory:
            output, body = Path(directory) / "data.json", Path(directory) / "body.md"
            with patch.object(repo, "read", side_effect=ValueError("incomplete sub-issues")), \
                 patch("sys.argv", ["repo_dashboard", "--json-output", str(output), "--body-output", str(body)]):
                repo.main()
            self.assertIn("Data unavailable: incomplete sub-issues", body.read_text())
            self.assertEqual("incomplete sub-issues", json.loads(output.read_text())["error"])

    def test_previous_file_supplies_last_good_stats_and_its_time(self):
        with tempfile.TemporaryDirectory() as directory:
            output, body, prev = Path(directory) / "data.json", Path(directory) / "body.md", Path(directory) / "prev.json"
            prev.write_text(json.dumps({"updatedAt": "2026-11-23T20:00:00+00:00", "stats": {"r": {"commits": {"total": 5}}}}))
            with patch.object(repo, "read", return_value={"epics": [], "priority_body": ""}) as read,                  patch("sys.argv", ["repo_dashboard", "--json-output", str(output), "--body-output", str(body), "--previous", str(prev)]):
                repo.main()
            read.assert_called_once_with({"r": {"commits": {"total": 5}}}, "2026-11-23T20:00:00+00:00")
            with patch.object(repo, "read", return_value={"epics": [], "priority_body": ""}) as read,                  patch("sys.argv", ["repo_dashboard", "--json-output", str(output), "--body-output", str(body), "--previous", str(Path(directory) / "none.json")]):
                repo.main()  # a missing or unreadable previous file is just no earlier value
            read.assert_called_once_with(None, None)

    def test_a_previous_file_nested_too_deep_for_json_is_ignored_not_fatal(self):
        # roadmap #37 review: json.loads raises RecursionError on a deeply nested file, which main() did not catch
        with tempfile.TemporaryDirectory() as directory:
            output, body, prev = Path(directory) / "data.json", Path(directory) / "body.md", Path(directory) / "prev.json"
            prev.write_text("[" * 100000 + "]" * 100000)
            with patch.object(repo, "read", return_value={"epics": [], "priority_body": ""}) as read,                     patch("sys.argv", ["repo_dashboard", "--json-output", str(output), "--body-output", str(body), "--previous", str(prev)]):
                repo.main()
            read.assert_called_once_with(None, None)

    def test_non_object_previous_file_does_not_break_fresh_collection(self):
        with tempfile.TemporaryDirectory() as directory:
            output, body, prev = [Path(directory) / n for n in ("data.json", "body.md", "previous.json")]
            for value in ([], "bad", 1, None):
                prev.write_text(json.dumps(value))
                with patch.object(repo, "read", return_value={"epics": [], "priority_body": ""}), patch(
                        "sys.argv", ["repo", "--previous", str(prev), "--json-output", str(output), "--body-output", str(body)]):
                    repo.main()
                self.assertEqual([], json.loads(output.read_text())["epics"])

    def test_previous_active_work_is_supplied_even_without_previous_stats(self):
        with tempfile.TemporaryDirectory() as directory:
            output, body, prev = [Path(directory) / n for n in ("data.json", "body.md", "previous.json")]
            prev.write_text(json.dumps({"activeWork": {"error": "old failure"}}))
            with patch.object(repo, "read", return_value={"epics": [], "priority_body": ""}), patch(
                    "sys.argv", ["repo", "--previous", str(prev), "--json-output", str(output), "--body-output", str(body)]):
                repo.main()
            self.assertEqual({"error": "old failure"}, repo.collect_active.call_args.args[-1])
            self.assertEqual({"error": "Active work read failed"}, json.loads(output.read_text())["activeWork"])

    def test_a_failed_gh_call_says_why_in_the_unavailable_reason_without_secrets(self):
        error = subprocess.CalledProcessError(1, ["gh", "api", "graphql"], output="",
                                              stderr="gh: API rate limit exceeded for installation (HTTP 403)\nsecond line")
        with tempfile.TemporaryDirectory() as directory:
            output, body = Path(directory) / "data.json", Path(directory) / "body.md"
            with patch.object(repo, "read", side_effect=error), \
                 patch("sys.argv", ["repo_dashboard", "--json-output", str(output), "--body-output", str(body)]):
                repo.main()
            reason = json.loads(output.read_text())["error"]
            self.assertIn("Repository read failed (CalledProcessError)", reason)
            self.assertIn("API rate limit exceeded", reason)
            self.assertNotIn("second line", reason)
        self.assertEqual("gh exited 1 with no output", repo.failure_detail(
            subprocess.CalledProcessError(1, ["gh"], output="", stderr="  \n")))
        self.assertLessEqual(len(repo.failure_detail(subprocess.CalledProcessError(1, ["gh"], stderr="x" * 900))), 200)

    def _fake_gh(self, queries, big_epic=None):
        """A stand-in for gh: seven epics, one child each; `big_epic` says it has another page of children."""
        repo_ref = {"nameWithOwner": repo.R}

        def child(number):
            return {"number": number, "title": f"C{number}", "state": "OPEN", "body": "", "repository": repo_ref,
                    "labels": {"pageInfo": {"hasNextPage": False}, "nodes": []},
                    "blockedBy": {"pageInfo": {"hasNextPage": False}, "nodes": [{"number": 1, "title": "x", "repository": repo_ref}]},
                    "closedByPullRequestsReferences": {"pageInfo": {"hasNextPage": False}, "nodes": []}}

        def epic(number):
            return dict(child(number), title=f"E{number}", labels={"pageInfo": {"hasNextPage": False}, "nodes": [{"name": "epic"}]})

        def run(*args):
            if args[2] != "graphql":
                return json.dumps({"body": ""})
            query = args[-1].removeprefix("query=")
            queries.append(query)
            if "lastEditedAt" in query:
                return json.dumps(ORDER)
            if 'labels:["epic"]' in query:
                return json.dumps([{"data": {"repository": {"issues": {"nodes": [epic(n) for n in range(1, 8)]}}}}])
            aliases = re.findall(r"e(\d+):issue\(number:", query)
            if aliases:
                return json.dumps({"data": {"repository": {f"e{n}": {"subIssues": {
                    "nodes": [child(int(n) * 10)], "pageInfo": {"hasNextPage": int(n) == big_epic, "endCursor": "more"}}} for n in aliases}}})
            number = int(re.search(r"issue\(number:(\d+)\)", query)[1])
            return json.dumps([{"data": {"repository": {"issue": {"subIssues": {"nodes": [child(number * 10), child(number * 100)]}}}}}])
        return run

    def test_the_children_of_many_epics_are_read_in_batched_requests(self):
        queries = []
        with patch.object(repo, "run", self._fake_gh(queries)), patch.object(repo, "collect", return_value={}):
            snapshot = repo.read()
        child_requests = [q for q in queries if "subIssues" in q]
        self.assertEqual(2, len(child_requests))  # six epics, then one; not seven requests
        self.assertEqual([[n * 10] for n in range(1, 8)],
                         [[c["number"] for c in epic["children"]] for epic in snapshot["epics"]])

    def test_an_epic_with_more_children_than_one_page_falls_back_to_its_own_paginated_read(self):
        queries = []
        with patch.object(repo, "run", self._fake_gh(queries, big_epic=3)), patch.object(repo, "collect", return_value={}):
            snapshot = repo.read()
        self.assertEqual(3, len([q for q in queries if "subIssues" in q]))  # two batches plus epic 3's own pages
        self.assertEqual([30, 300], [c["number"] for c in snapshot["epics"][2]["children"]])
        self.assertEqual([[n * 10] for n in (1, 2, 4, 5, 6, 7)],
                         [[c["number"] for c in epic["children"]] for epic in snapshot["epics"] if epic["number"] != 3])

    # 2026-11-23 16:14Z: one GitHub GraphQL hiccup in the data job became the deployed "Data unavailable" page. A read retries a
    # transient failure (GraphQL "Something went wrong", a 5xx, a timeout) a few times before it gives up; a real refusal is not retried.
    def failure(self, message):
        return subprocess.CalledProcessError(1, ["gh", "api", "graphql"], output="", stderr=message)

    def test_a_read_retries_a_transient_github_failure_and_then_succeeds(self):
        transient = self.failure("gh: Something went wrong while executing your query on 2026-11-23T16:14:40Z. Please include `D01F:10C6B` when reporting this")
        good = subprocess.CompletedProcess(["gh"], 0, stdout="{}", stderr="")
        sleeps = []
        with patch.object(repo.subprocess, "run", side_effect=[transient, self.failure("gh: HTTP 502: Bad Gateway"), good]) as call, \
             patch.object(repo.time, "sleep", side_effect=sleeps.append):
            self.assertEqual(repo.run("gh", "api", "graphql"), "{}")
        self.assertEqual(call.call_count, 3)
        self.assertEqual(sleeps, [2, 5])

    def test_a_read_gives_up_after_three_transient_failures_with_the_last_reason(self):
        with patch.object(repo.subprocess, "run", side_effect=[self.failure("gh: HTTP 503: Service Unavailable")] * 3) as call, \
             patch.object(repo.time, "sleep"):
            with self.assertRaises(subprocess.CalledProcessError) as caught:
                repo.run("gh", "api", "graphql")
        self.assertEqual(call.call_count, 3)
        self.assertIn("503", caught.exception.stderr)

    def test_a_real_refusal_and_a_write_are_never_retried(self):
        for args, message in [(("gh", "api", "graphql"), "gh: API rate limit exceeded for installation (HTTP 403)"),
                              (("gh", "api", "graphql"), "gh: Bad credentials (HTTP 401)"),
                              (("gh", "api", "--method", "PATCH", "repos/x/issues/755"), "gh: Something went wrong while executing your query")]:
            with self.subTest(args=args), patch.object(repo.subprocess, "run", side_effect=[self.failure(message)] * 3) as call, \
                 patch.object(repo.time, "sleep") as sleep:
                with self.assertRaises(subprocess.CalledProcessError):
                    repo.run(*args)
            self.assertEqual(call.call_count, 1)
            sleep.assert_not_called()

    def test_paginated_reads_reject_graphql_errors(self):
        pages = [{"data":{"repository":{"issues":{"nodes":[{"number":749}]}}}},
                 {"data":{"repository":{"issues":{"nodes":[{"number":750}]}}}}]
        with patch.object(repo, "run", return_value=json.dumps(pages)) as run:
            self.assertEqual([749, 750], [i["number"] for i in repo.nodes("query", ("repository", "issues"))])
            self.assertIn("--paginate", run.call_args.args)
        with patch.object(repo, "run", return_value='[{"errors":[{"message":"denied"}]}]'):
            with self.assertRaisesRegex(ValueError, "GitHub query failed"):
                repo.nodes("query", ("repository", "issues"))

    def test_write_only_changes_the_body_when_material_data_changes(self):
        _, body = repo.generate(self.fixture)
        with tempfile.TemporaryDirectory() as directory:
            argv = ["repo", "--write", "--json-output", str(Path(directory) / "data.json"),
                    "--body-output", str(Path(directory) / "body.md")]
            for current, calls in [(body, 1), ("old body", 2)]:
                with patch("sys.argv", argv), patch.object(repo, "read", return_value=self.fixture), \
                     patch.object(repo, "run", return_value=json.dumps({"body": current})) as run:
                    repo.main()
                self.assertEqual(calls, run.call_count)
                if calls == 2:
                    self.assertIn("PATCH", run.call_args.args)

    def test_partial_nested_reads_are_not_published_as_complete_counts(self):
        self.fixture["epics"][0]["children"][0]["closedByPullRequestsReferences"]["pageInfo"]["hasNextPage"] = True
        with self.assertRaisesRegex(ValueError, "Incomplete linked pull requests"):
            repo.generate(self.fixture)


class BlockerTests(unittest.TestCase):
    def setUp(self):
        self.child = dict(number=209, title="Blocked slice", state="OPEN", body="",
                          labels={"nodes": [{"name": "blocked"}]},
                          blockedBy={"nodes": [], "pageInfo": {"hasNextPage": False}},
                          closedByPullRequestsReferences={"nodes": [], "pageInfo": {"hasNextPage": False}})
        self.epic = dict(number=750, title="Reliability", state="OPEN", body="",
                         labels={"nodes": []}, children=[self.child],
                         blockedBy={"nodes": [], "pageInfo": {"hasNextPage": False}})
        self.snapshot = {"epics": [self.epic], "priority_body": "",
                         "blocker_titles": {"55": "Roster", "12": "Reply"},
                         "blocker_states": {"55": "OPEN", "12": "OPEN"}}

    def generate(self):
        return repo.generate(self.snapshot)[0]

    def test_body_blocker_reason_role_and_epic_rollup(self):
        self.child["labels"]["nodes"] = []
        self.child["body"] = "Blocked by #55: waiting on roster\nClears it: Engineering"
        data = self.generate()
        epic = data["epics"][0]
        blocker = {"number": 55, "title": "Roster", "reason": "waiting on roster", "clearsIt": "Engineering"}
        self.assertTrue(epic["blocked"])
        self.assertEqual([209], epic["blockers"])
        self.assertEqual([blocker], epic["blockerDetails"])
        self.assertEqual([dict(number=209, title="Blocked slice", blockers=[blocker], clearsIt="Engineering")],
                         epic["blockedChildren"])
        self.assertEqual([], data["needsBlocker"])

    def test_unstated_blocker_is_explicit_and_needs_source_fix(self):
        data = self.generate()
        epic = data["epics"][0]
        self.assertTrue(epic["blocked"])
        self.assertEqual([dict(number=None, title="No blocker recorded", reason="No blocker recorded",
                               clearsIt="Unassigned")], epic["blockedChildren"][0]["blockers"])
        self.assertEqual([dict(epic=750, number=209, title="Blocked slice", clearsIt="Unassigned")],
                         data["needsBlocker"])

    def test_multiple_body_references_are_unique_and_reasons_bounded(self):
        self.child["body"] = "Blocked by #55, #12 and #55: " + "x" * 100
        blockers = self.generate()["epics"][0]["blockerDetails"]
        self.assertEqual([55, 12], [b["number"] for b in blockers])
        self.assertEqual(["x" * 80] * 2, [b["reason"] for b in blockers])
        self.child["body"] = "Blocked by #55"
        self.assertEqual("Roster", self.generate()["epics"][0]["blockerDetails"][0]["reason"])

    def test_relation_beats_body_and_private_content_never_leaves_generator(self):
        self.child["body"] = "Blocked by #12: PRIVATE reason\nClears it: Quality"
        relation = {"number": 55, "title": "Roster", "state": "OPEN",
                    "repository": {"nameWithOwner": repo.R}}
        self.child["blockedBy"]["nodes"] = [relation]
        self.assertEqual([dict(number=55, title="Roster", reason="Roster", clearsIt="Quality")],
                         self.generate()["epics"][0]["blockerDetails"])
        self.child["body"] = "Blocked by #55: waiting on roster\nClears it: Quality"
        self.assertEqual("waiting on roster", self.generate()["epics"][0]["blockerDetails"][0]["reason"])
        relation.update(title="PRIVATE title", repository={"nameWithOwner": "danswett/slipgates-fleet"})
        for state in (None, "UNKNOWN", "OPEN", "CLOSED", "MERGED"):
            with self.subTest(private_state=state):
                relation["state"] = state
                data, body = repo.generate(self.snapshot)
                self.assertNotIn("PRIVATE", json.dumps(data) + body)
                self.assertEqual(dict(number=55, title="private item", reason="private item", clearsIt="Quality"),
                                 data["epics"][0]["blockerDetails"][0])

    def test_private_body_reference_is_redacted_and_unknown_role_is_unassigned(self):
        for reference in ("danswett/slipgates-fleet#313",
                          "https://github.com/danswett/slipgates-fleet/issues/313"):
            self.child["body"] = f"Blocked by {reference}: PRIVATE reason\nClears it: PRIVATE person"
            data, body = repo.generate(self.snapshot)
            self.assertNotIn("PRIVATE", json.dumps(data) + body)
            self.assertEqual(dict(number=313, title="private item", reason="private item", clearsIt="Unassigned"),
                             data["epics"][0]["blockerDetails"][0])

    def test_closed_children_do_not_block_but_epic_own_blockers_do(self):
        self.child["state"] = "CLOSED"
        epic = self.generate()["epics"][0]
        self.assertFalse(epic["blocked"])
        self.assertEqual([], epic["blockedChildren"])
        self.epic["body"] = "Blocked by #12\nClears it: Product"
        epic = self.generate()["epics"][0]
        self.assertTrue(epic["blocked"])
        self.assertEqual("Reply", epic["blockerDetails"][0]["reason"])
        self.assertEqual("Product", epic["blockerDetails"][0]["clearsIt"])

    def test_partial_blocker_relations_fail_visibly(self):
        self.child["blockedBy"]["pageInfo"]["hasNextPage"] = True
        with self.assertRaisesRegex(ValueError, "Incomplete blocker relations"):
            self.generate()

    def test_closed_relation_blockers_do_not_block_children_or_epics(self):
        self.child["labels"]["nodes"] = []
        for issue in (self.child, self.epic):
            for state in ("CLOSED", "MERGED"):
                with self.subTest(issue=issue["number"], state=state):
                    issue["blockedBy"]["nodes"] = [
                        dict(number=55, title="Roster", state=state,
                             repository={"nameWithOwner": repo.R})]
                    epic = self.generate()["epics"][0]
                    self.assertFalse(epic["blocked"])
                    self.assertEqual([], epic["blockerDetails"])
                    self.assertEqual([], epic["blockedChildren"])

    def test_body_blockers_keep_only_open_references_and_their_reasons(self):
        self.child["body"] = "Blocked by #55: finished roster\nBlocked by #12: waiting on reply"
        for state in ("CLOSED", "MERGED"):
            with self.subTest(state=state):
                self.snapshot["blocker_states"]["55"] = state
                epic = self.generate()["epics"][0]
                expected = [dict(number=12, title="Reply", reason="waiting on reply", clearsIt="Unassigned")]
                self.assertEqual(expected, epic["blockerDetails"])
                self.assertEqual(expected, epic["blockedChildren"][0]["blockers"])
                self.assertEqual([209], epic["blockers"])

    def test_mixed_relation_blockers_preserve_open_reasons(self):
        self.child["body"] = "Blocked by #55: finished roster\nBlocked by #12: waiting on reply"
        self.child["blockedBy"]["nodes"] = [
            dict(number=55, title="Roster", state="CLOSED", repository={"nameWithOwner": repo.R}),
            dict(number=12, title="Reply", state="OPEN", repository={"nameWithOwner": repo.R})]
        self.assertEqual([dict(number=12, title="Reply", reason="waiting on reply", clearsIt="Unassigned")],
                         self.generate()["epics"][0]["blockerDetails"])

    def test_all_closed_blockers_preserve_only_explicit_blocked_label(self):
        self.child["body"] = "Blocked by #55"
        self.snapshot["blocker_states"]["55"] = "CLOSED"
        for relation in ([], [dict(number=55, title="Roster", state="CLOSED",
                                  repository={"nameWithOwner": repo.R})]):
            self.child["blockedBy"]["nodes"] = relation
            for label in (None, "blocked", "status:blocked"):
                with self.subTest(relation=bool(relation), label=label):
                    self.child["labels"]["nodes"] = [{"name": label}] if label else []
                    data = self.generate()
                    epic = data["epics"][0]
                    self.assertEqual(bool(label), epic["blocked"])
                    self.assertEqual([209] if label else [], epic["blockers"])
                    self.assertEqual([None] if label else [],
                                     [b["number"] for b in epic["blockerDetails"]])
                    self.assertEqual(1 if label else 0, len(data["needsBlocker"]))
                    if label:
                        self.assertEqual("No blocker recorded", epic["blockerDetails"][0]["title"])

    def test_closed_relations_do_not_fall_back_to_open_body_references(self):
        self.child["labels"]["nodes"] = []
        self.child["body"] = "Blocked by #12"
        self.child["blockedBy"]["nodes"] = [
            dict(number=55, title="Roster", state="CLOSED", repository={"nameWithOwner": repo.R})]
        self.assertFalse(self.generate()["epics"][0]["blocked"])

    def test_unknown_blocker_states_fail_visibly(self):
        self.child["body"] = "Blocked by #55"
        for state in ("UNKNOWN", None):
            self.snapshot["blocker_states"]["55"] = state
            for relation in ([], [dict(number=55, title="Roster", state=state,
                                      repository={"nameWithOwner": repo.R})]):
                with self.subTest(state=state, relation=bool(relation)):
                    self.child["blockedBy"]["nodes"] = relation
                    with self.assertRaisesRegex(ValueError, "Unknown blocker state"):
                        self.generate()

    def test_private_sub_issue_cannot_publish_its_title_or_body(self):
        self.child.update(title="PRIVATE child", body="Blocked by #55: PRIVATE reason",
                          repository={"nameWithOwner": "danswett/slipgates-fleet"})
        data = self.generate()
        self.assertNotIn("PRIVATE", json.dumps(data))
        self.assertNotIn("209", json.dumps(data))
        self.assertFalse(data["epics"][0]["blocked"])
        self.assertEqual(0, data["epics"][0]["open"])
        self.assertEqual([], data["needsBlocker"])

    def test_read_fetches_bodies_relations_and_only_public_fallback_titles(self):
        self.child["body"] = "Blocked by #55 and danswett/slipgates-fleet#313"
        epic = {k: v for k, v in self.epic.items() if k != "children"}
        with patch.object(repo, "nodes", side_effect=[[epic]]) as nodes, \
             patch.object(repo, "batched_children", return_value={epic["number"]: [self.child]}), \
             patch.object(repo, "run", side_effect=[json.dumps(ORDER),
                                                    json.dumps({"title": "Roster", "state": "closed"})]) as run, \
             patch.object(repo, "collect", return_value={}) as collect:
            data = repo.read(previous={"r": {}}, previous_at="2026-12-02T00:00:00Z")
        collect.assert_called_once_with(run, previous={"r": {}}, previous_at="2026-12-02T00:00:00Z")
        queries = " ".join(call.args[0] for call in nodes.call_args_list)
        self.assertIn("body", queries)
        self.assertIn("nodes{number title state repository", queries)
        self.assertEqual(["graphql", "repos/danswett/agent-bridge/issues/55"],
                         [call.args[2] for call in run.call_args_list])
        self.assertEqual("Roster", data["blocker_titles"]["55"])
        self.assertEqual("CLOSED", data["blocker_states"]["55"])
        public, body = repo.generate(data)
        self.assertNotIn("slipgates-fleet", json.dumps(public) + body)
        self.assertEqual("private item", public["epics"][0]["blockerDetails"][0]["title"])
        self.child["labels"]["nodes"] = []
        self.child["body"] = "Blocked by #55"
        self.assertFalse(repo.generate(data)[0]["epics"][0]["blocked"])

    def test_unknown_rest_blocker_states_fail_visibly(self):
        self.child["body"] = "Blocked by #55"
        for state in ("unknown", None):
            with self.subTest(state=state), \
                 patch.object(repo, "nodes", return_value=[dict(self.epic)]), \
                 patch.object(repo, "batched_children", return_value={self.epic["number"]: [dict(self.child)]}), \
                 patch.object(repo, "run", side_effect=[json.dumps(ORDER),
                     json.dumps({"title": "Roster", "state": state})]), \
                 patch.object(repo, "collect", return_value={}):
                with self.assertRaisesRegex(ValueError, "Unknown blocker state"):
                    repo.generate(repo.read())

    def test_read_reuses_known_states_and_fetches_body_reference_once(self):
        self.epic["body"] = "Blocked by #209, #55"
        self.child["body"] = "Blocked by #55"
        self.child["labels"]["nodes"] = []
        self.child["state"] = "CLOSED"
        other = dict(self.child, number=210, title="Another slice", state="OPEN")
        epic = {k: v for k, v in self.epic.items() if k != "children"}
        with patch.object(repo, "nodes", return_value=[epic]), \
             patch.object(repo, "batched_children", return_value={epic["number"]: [self.child, other]}), \
             patch.object(repo, "run", side_effect=[json.dumps(ORDER),
                                                    json.dumps({"title": "Roster", "state": "open"})]) as run, \
             patch.object(repo, "collect", return_value={}):
            data = repo.read()
        self.assertEqual(2, run.call_count)
        self.assertEqual({"750": "OPEN", "209": "CLOSED", "210": "OPEN", "55": "OPEN"},
                         data["blocker_states"])
        self.assertEqual([55], [b["number"] for b in repo.generate(data)[0]["epics"][0]["blockerDetails"]])


class OrderMovementTests(unittest.TestCase):
    def test_order_block_overrides_table_and_ignores_non_epics(self):
        epics = [{"number": n, "state": "OPEN"} for n in (750, 749)]
        body = "| 1 | #749 |\n<!-- roadmap-order -->\n1. #1927 #750\n2. #750\n| 3 | #749 |\n<!-- /roadmap-order -->"
        self.assertEqual(dict(source="#696 block", editedAt="2026-12-03T19:00:00Z", confirmedOn=None,
                              ranked=[750, 749], ignored=[1927]),
                         repo.epic_order(body, epics, "2026-12-03T19:00:00Z"))

    def test_only_first_current_table_and_first_reference_in_epic_cell(self):
        body = ("## Earlier orders\n| Rank | Epic |\n| 1 | #749 |\n## Current order\n"
                "prose | ignored | #749 | #998\n| Rank | Epic |\n|---|---|\n"
                "| 1 | #1927 #749 | #999 |\n| 2 | #750\n| 3 | #748 |\n\n| Rank | Epic |\n| 4 | #749 |")
        result = repo.epic_order(body, [{"number": n, "state": "OPEN"} for n in (749, 750)] +
                                [{"number": 748, "state": "CLOSED"}])
        self.assertEqual([750], result["ranked"])
        self.assertEqual([1927, 748], result["ignored"])
        self.assertEqual("#696 table", result["source"])

    def test_latest_valid_confirmation_never_publishes_by_text(self):
        body = "\n".join(["**Order confirmed 2026-12-01 by PRIVATE**",
                          "> _order confirmed 2026-12-04 by PRIVATE_",
                          "Order confirmed 2026-12-05 by PRIVATE", "Order confirmed 2026-02-30 by PRIVATE"])
        result = repo.epic_order(body, [], now=datetime.fromisoformat("2026-12-04T07:59:00+00:00"))
        self.assertEqual("2026-12-04", result["confirmedOn"])
        self.assertNotIn("PRIVATE", json.dumps(result))

    def test_movement_boundaries_empty_and_unprioritised(self):
        now = datetime.fromisoformat("2026-12-03T19:00:00+00:00")
        epic = {"createdAt": "2026-11-01T00:00:00Z"}
        children = [dict(state="OPEN", labels={"nodes": [{"name": "priority:P1"}]}),
                    dict(state="OPEN", labels={"nodes": [{"name": "P0"}]}),
                    dict(state="CLOSED", closedAt="2026-12-03T18:00:00Z", labels={"nodes": []})]
        result = repo.movement(epic, children, [], now)
        self.assertEqual((1, 1, 1, False, False), tuple(result[k] for k in
                         ("closed_24h", "closed_7d", "unprioritised_open", "stalled", "empty")))
        for at, stalled in [("2026-11-30T19:00:00Z", True), ("2026-11-30T19:00:01Z", False)]:
            children[-1]["closedAt"] = at
            self.assertEqual(stalled, repo.movement(epic, children, [], now)["stalled"])
            self.assertFalse(repo.movement(epic, children, [{"mergedAt": "2026-12-03T18:00:00Z"}], now)["stalled"])
        self.assertTrue(repo.movement(epic, [], [], now)["empty"])
        self.assertTrue(repo.movement(epic, children[:2], [], now)["stalled"])

    def test_order_edit_timestamp_reaches_json(self):
        fixture = json.loads(Path(__file__).with_name("repository_fixture.json").read_text())
        fixture["order_edited_at"] = "2026-12-03T19:00:00Z"
        self.assertEqual(fixture["order_edited_at"], repo.generate(fixture)[0]["order"]["editedAt"])
