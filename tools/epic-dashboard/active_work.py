"""One bounded public query; only allowlisted, scrubbed active-work fields leave here."""
import json
import re
import subprocess
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

R = "danswett/agent-bridge"
STAMP = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$")
CI = {None, "SUCCESS", "FAILURE", "ERROR", "PENDING", "EXPECTED"}


def scrub(text):
    return re.sub(r"\bagent_bridge_[0-9a-f]+\b|\b(?:[0-9a-f]{32}|[0-9a-f]{16})\b|\bDSWETT-[\w-]+\b|\bVM\d+\b",
                  "[redacted]", text, flags=re.I)


def timestamp(value):
    return isinstance(value, str) and bool(STAMP.fullmatch(value)) and datetime.fromisoformat(value.replace("Z", "+00:00"))


def valid(value):
    try:
        if set(value) - {"collectedAt", "open", "landed", "ownerIssues", "ownerTotal", "ownerTruncated", "stale_since"}:
            return False
        if not timestamp(value["collectedAt"]) or ("stale_since" in value and not timestamp(value["stale_since"])):
            return False
        for kind, fields in [("open", {"number", "title", "isDraft", "updatedAt", "ci", "conflict", "armed", "held", "epics", "ownerReason"}),
                             ("landed", {"number", "title", "mergedAt", "epics"})]:
            page = value[kind]
            if set(page) != ({"total", "truncated", "prs"} | ({"since"} if kind == "landed" else set())):
                return False
            if type(page["total"]) is not int or page["total"] < len(page["prs"]) or type(page["truncated"]) is not bool or len(page["prs"]) > 100:
                return False
            if kind == "landed" and not timestamp(page["since"]):
                return False
            for pr in page["prs"]:
                if set(pr) != fields or type(pr["number"]) is not int or pr["number"] <= 0 or not isinstance(pr["title"], str):
                    return False
                if not isinstance(pr["epics"], list) or any(type(n) is not int or n <= 0 for n in pr["epics"]) or not timestamp(pr["updatedAt" if kind == "open" else "mergedAt"]):
                    return False
                if kind == "open" and (pr["ci"] not in CI or any(type(pr[k]) is not bool for k in ("isDraft", "conflict", "armed", "held")) or
                                       not (pr["ownerReason"] is None or isinstance(pr["ownerReason"], str) and len(pr["ownerReason"]) <= 80)):
                    return False
        return (type(value["ownerTotal"]) is int and value["ownerTotal"] >= len(value["ownerIssues"]) and
                type(value["ownerTruncated"]) is bool and len(value["ownerIssues"]) <= 50 and all(
                    set(i) == {"number", "title", "updatedAt"} and type(i["number"]) is int and i["number"] > 0 and
                    isinstance(i["title"], str) and timestamp(i["updatedAt"]) for i in value["ownerIssues"]))
    except (KeyError, TypeError, ValueError, OverflowError):
        return False


def collect_active(run, epics, owner_role, body_blockers, previous=None, now=None):
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    since = now.astimezone(ZoneInfo("America/Los_Angeles")).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc).isoformat()
    refs = "closingIssuesReferences(first:10){nodes{number repository{nameWithOwner}}}"
    page = "issueCount pageInfo{hasNextPage} nodes"
    query = (f'query{{open:search(type:ISSUE,first:100,query:"repo:{R} is:pr is:open"){{{page}{{...on PullRequest{{'
             'number title isDraft updatedAt mergeable mergeStateStatus autoMergeRequest{enabledAt} labels(first:20){nodes{name}} body '
             f'commits(last:1){{nodes{{commit{{statusCheckRollup{{state}}}}}}}} {refs}}}}}}}'
             f'landed:search(type:ISSUE,first:100,query:"repo:{R} is:pr is:merged merged:>={since}"){{{page}{{...on PullRequest{{number title mergedAt {refs}}}}}}}'
             f'owner:search(type:ISSUE,first:50,query:"repo:{R} is:issue is:open label:needs-owner"){{{page}{{...on Issue{{number title updatedAt}}}}}}'
             'rateLimit{cost remaining}}')
    def groups(pr):
        closed = {i["number"] for i in pr["closingIssuesReferences"]["nodes"] if i["repository"]["nameWithOwner"] == R}
        return [e["number"] for e in epics if closed & {e["number"], *(c["number"] for c in e["children"])}]
    def clean(pr, opened):
        result = dict(number=pr["number"], title=scrub(pr["title"]), epics=groups(pr))
        if not opened:
            return dict(result, mergedAt=pr["mergedAt"])
        labels = {l["name"] for l in pr["labels"]["nodes"]}
        commits = pr["commits"]["nodes"]
        rollup = commits[-1]["commit"]["statusCheckRollup"] if commits else None
        reasons = [reason if repo == R else "private item" for (repo, _), reason in
                   body_blockers(dict(pr, body=scrub(pr["body"]))).items()]
        owner = "needs-owner" in labels or owner_role(pr) == "Owner"
        return dict(result, isDraft=pr["isDraft"], updatedAt=pr["updatedAt"], ci=rollup["state"] if rollup else None,
                    conflict=pr["mergeable"] == "CONFLICTING" or pr["mergeStateStatus"] == "DIRTY",
                    armed=pr["autoMergeRequest"] is not None, held="hold" in labels,
                    ownerReason=scrub("; ".join(filter(None, reasons)) or "Needs owner")[:80] if owner else None)
    try:
        answer = json.loads(run("gh", "api", "graphql", "-f", f"query={query}"))
        if answer.get("errors"):
            raise ValueError("Active work query failed")
        data = answer["data"]
        result = dict(collectedAt=now.isoformat(), ownerTotal=data["owner"]["issueCount"],
                      ownerTruncated=data["owner"]["pageInfo"]["hasNextPage"], ownerIssues=[
                          dict(number=i["number"], title=scrub(i["title"]), updatedAt=i["updatedAt"]) for i in data["owner"]["nodes"]])
        for kind in ("open", "landed"):
            result[kind] = dict(total=data[kind]["issueCount"], truncated=data[kind]["pageInfo"]["hasNextPage"],
                                prs=[clean(pr, kind == "open") for pr in data[kind]["nodes"]])
        result["landed"]["since"] = since
        if not valid(result):
            raise ValueError("Active work invalid")
        return result
    except (subprocess.CalledProcessError, OSError, ValueError, KeyError, TypeError, OverflowError):
        print("Active work: Data unavailable; retaining a valid previous value if present.")
        if valid(previous):
            carried = json.loads(json.dumps(previous))
            for item in [*carried["open"]["prs"], *carried["landed"]["prs"], *carried["ownerIssues"]]:
                item["title"] = scrub(item["title"])
                if item.get("ownerReason") is not None:
                    item["ownerReason"] = scrub(item["ownerReason"])[:80]
            return dict(carried, stale_since=previous.get("stale_since", previous["collectedAt"]))
        return {"error": "Active work read failed"}
