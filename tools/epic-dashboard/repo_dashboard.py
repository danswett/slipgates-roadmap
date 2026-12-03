"""Generate #755 and shared JSON from public repository issues, never Project data."""
import argparse
import html
import json
import re
import subprocess
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from stats import collect
from followups import is_followup

R = "danswett/agent-bridge"
PACIFIC = ZoneInfo("America/Los_Angeles")
FIELDS = ("number title state body repository{nameWithOwner} labels(first:100){pageInfo{hasNextPage} nodes{name}} "
          "blockedBy(first:100){pageInfo{hasNextPage} nodes{number title state repository{nameWithOwner}}}")
PAGE = "pageInfo{hasNextPage endCursor} nodes"
ROOT = 'repository(owner:"danswett",name:"agent-bridge")'
REFERENCE = re.compile(r"(?:(?:https://github\.com/)?([\w.-]+/[\w.-]+)(?:/issues/|#)|#)(\d+)")
ROLES = {"Engineering", "Quality", "Product", "SRE", "Creative", "Migration", "Owner"}
MAX_SUB_ISSUE_DEPTH = 3


def body_blockers(issue):
    result = {}
    for line in re.findall(r"(?im)^\s*Blocked by[ \t]+(.+)$", issue.get("body") or ""):
        refs = list(REFERENCE.finditer(line))
        reason = line[refs[-1].end():].strip(" \t\r:;,.-")[:80] if refs else ""
        for ref in refs:
            result.setdefault((ref[1] or R, int(ref[2])), reason)
    return result


def owner_role(issue):
    match = re.search(r"(?im)^\s*Clears it:[ \t]*([^\r\n]+)", issue.get("body") or "")
    role = match[1].strip() if match else ""
    return role if role in ROLES else "Unassigned"


def public_epics(epics):
    return [dict(epic, children=[c for c in epic["children"]
                                if c.get("repository", {}).get("nameWithOwner", R) == R and not is_followup(c)])
            for epic in epics if not is_followup(epic)]


def blocker_is_open(state):
    if state not in ("OPEN", "CLOSED", "MERGED"):
        raise ValueError("Unknown blocker state")
    return state == "OPEN"


def blocker_details(issue, titles, states, labels):
    if issue["state"] != "OPEN":
        return []
    relation = issue.get("blockedBy", {"nodes": []})
    if relation.get("pageInfo", {}).get("hasNextPage"):
        raise ValueError("Incomplete blocker relations")
    declared = body_blockers(issue)
    sources = [(b["repository"]["nameWithOwner"], b["number"], b["title"]) for b in relation["nodes"]
               if b["repository"]["nameWithOwner"] != R or blocker_is_open(b.get("state"))]
    if not relation["nodes"]:
        sources = [(repo, number, titles[str(number)] if repo == R else "private item")
                   for repo, number in declared
                   if repo != R or blocker_is_open(states.get(str(number)))]
    result = []
    for repo, number, title in sources:
        public = repo == R
        result.append(dict(number=number, title=title if public else "private item",
                           reason=(declared.get((repo, number)) or title)[:80] if public else "private item",
                           clearsIt=owner_role(issue)))
    if not result and labels & {"blocked", "status:blocked"}:
        result.append(dict(number=None, title="No blocker recorded", reason="No blocker recorded",
                           clearsIt=owner_role(issue)))
    return result


# A GitHub hiccup (a GraphQL "Something went wrong", a 5xx, a timeout) must not become the deployed "Data unavailable" page
# (2026-11-23 16:14Z): a read is tried up to three times, waiting 2 s then 5 s. A real refusal (401, 403, 404, rate limit) and any
# write (--method) are never retried.
TRANSIENT = re.compile(r"Something went wrong while executing your query|HTTP 5\d\d|timed? ?out|EOF|connection (?:reset|refused)", re.IGNORECASE)
RETRY_WAITS = (2, 5)


def run(*args):
    attempt = 0
    while True:
        try:
            return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", check=True).stdout
        except subprocess.CalledProcessError as error:
            transient = "--method" not in args and isinstance(error.stderr, str) and TRANSIENT.search(error.stderr)
            if not transient or attempt >= len(RETRY_WAITS):
                raise
            time.sleep(RETRY_WAITS[attempt])
            attempt += 1


def failure_detail(error):
    """Why a gh call failed: the first line it printed to stderr, capped and with any token shape removed."""
    lines = ((error.stderr or "") if isinstance(error.stderr, str) else "").strip().splitlines()
    line = re.sub(r"(?:gh[pousr]_|github_pat_)\w+", "[redacted]", lines[0].strip())[:200] if lines else ""
    return line or f"gh exited {error.returncode} with no output"


def complete_nodes(connection, name, more=False):
    if (not isinstance(connection, dict) or not isinstance(connection.get("nodes"), list) or
            not isinstance(connection.get("pageInfo"), dict) or
            connection["pageInfo"].get("hasNextPage") is not more or
            any(not isinstance(node, dict) for node in connection["nodes"])):
        raise ValueError(f"Incomplete {name}")
    return connection["nodes"]


def issue_complete(issue, linked=False):
    if issue.get("state") not in ("OPEN", "CLOSED"):
        raise ValueError("Unknown issue state")
    fields = ("labels", "blockedBy") + (("closedByPullRequestsReferences",) if linked else ())
    for field in fields:
        name = {"labels": "issue labels", "blockedBy": "blocker relations",
                "closedByPullRequestsReferences": "linked pull requests"}[field]
        items = complete_nodes(issue.get(field), name)
        if field != "labels":
            for item in items:
                repository = item.get("repository", {})
                if not isinstance(repository, dict):
                    raise ValueError("Incomplete related repository")
                if repository.get("nameWithOwner", R) == R:
                    blocker_is_open(item.get("state"))


def nodes(query, path):
    pages = json.loads(run("gh", "api", "graphql", "--paginate", "--slurp", "-f", f"query={query}"))
    name = "sub-issues" if path[-1] == "subIssues" else path[-1]
    if not isinstance(pages, list) or not pages:
        raise ValueError(f"Incomplete {name}")
    result, cursors = [], set()
    for index, page in enumerate(pages):
        if not isinstance(page, dict):
            raise ValueError(f"Incomplete {name}")
        if page.get("errors"):
            raise ValueError("GitHub query failed")
        try:
            connection = page["data"]
            for key in path:
                connection = connection[key]
        except (KeyError, TypeError):
            raise ValueError(f"Incomplete {name}") from None
        more = index < len(pages) - 1
        result.extend(complete_nodes(connection, name, more))
        if more:
            cursor = connection["pageInfo"].get("endCursor")
            if not isinstance(cursor, str) or not cursor or cursor in cursors:
                raise ValueError(f"Incomplete {name}")
            cursors.add(cursor)
    return result


def read(previous=None, previous_at=None):
    epics = nodes(f'query($endCursor:String){{{ROOT}{{issues(first:100,after:$endCursor,'
                  f'labels:["epic"],states:[OPEN,CLOSED]){{{PAGE}{{{FIELDS}}}}}}}}}',
                  ("repository", "issues"))
    epics = [epic for epic in epics if not is_followup(epic)]
    children_by_number = {}
    for epic in epics:
        issue_complete(epic)
        children, visited = [], {epic["number"]}
        pending = [(epic["number"], 0)]
        for number, depth in pending:
            if number not in children_by_number:
                children_by_number[number] = nodes(
                    f'query($endCursor:String){{{ROOT}{{issue(number:{number}){{'
                    f'subIssues(first:100,after:$endCursor){{{PAGE}{{{FIELDS} '
                    'closedByPullRequestsReferences(first:100,includeClosedPrs:true){'
                    'pageInfo{hasNextPage} nodes{number state mergedAt repository{nameWithOwner}}}}}}}}',
                    ("repository", "issue", "subIssues"))
            for child in children_by_number[number]:
                repository = child.get("repository")
                if not isinstance(repository, dict) or not isinstance(repository.get("nameWithOwner"), str):
                    raise ValueError("Incomplete issue repository")
                if (repository["nameWithOwner"] != R or
                        is_followup(child) or child["number"] in visited):
                    continue
                issue_complete(child, linked=True)
                if depth >= MAX_SUB_ISSUE_DEPTH:
                    raise ValueError(f"Incomplete sub-issues: maximum depth {MAX_SUB_ISSUE_DEPTH} exceeded")
                visited.add(child["number"])
                children.append(child)
                pending.append((child["number"], depth + 1))
        epic["children"] = children
    priority = json.loads(run("gh", "api", f"repos/{R}/issues/696"))["body"]
    epics = public_epics(epics)
    issues = [issue for epic in epics for issue in [epic, *epic["children"]]]
    titles = {str(issue["number"]): issue["title"] for issue in issues
              if issue.get("repository", {}).get("nameWithOwner", R) == R and "title" in issue}
    states = {str(issue["number"]): issue["state"] for issue in issues
              if issue.get("repository", {}).get("nameWithOwner", R) == R}
    for issue in issues:
        if issue["state"] == "OPEN" and not issue["blockedBy"]["nodes"]:
            for repo, number in body_blockers(issue):
                if repo == R and (str(number) not in titles or str(number) not in states):
                    blocker = json.loads(run("gh", "api", f"repos/{R}/issues/{number}"))
                    titles[str(number)] = blocker["title"]
                    state = blocker.get("state")
                    states[str(number)] = state.upper() if isinstance(state, str) else state
    return {"epics": epics, "priority_body": priority, "blocker_titles": titles,
            "blocker_states": states, "stats": collect(run, previous=previous, previous_at=previous_at)}


def generate(snapshot, now=None):
    epics = public_epics(snapshot["epics"])
    now = now or datetime.now(PACIFIC)
    order = list(dict.fromkeys(int(n) for row in snapshot["priority_body"].splitlines()
                              if row.startswith("|") for n in re.findall(r"#(\d+)", row.split("|")[2])[:1]))
    def labels(issue):
        if issue["labels"].get("pageInfo", {}).get("hasNextPage"):
            raise ValueError("Incomplete issue labels")
        return {label["name"] for label in issue["labels"]["nodes"]}
    def priority(epic):
        rank = order.index(epic["number"]) if epic["number"] in order else len(order)
        level = min((int(s[-1]) for s in labels(epic) if re.fullmatch(r"priority:P[0-3]", s)), default=4)
        return rank, level, epic["number"]
    rows, needs_blocker = [], []
    for index, epic in enumerate(sorted(epics, key=priority), 1):
        children, prs, buckets = epic["children"], {}, [0] * 24
        details = blocker_details(epic, snapshot.get("blocker_titles", {}),
                                  snapshot.get("blocker_states", {}), labels(epic))
        blocked_children = []
        for child in children:
            blockers = blocker_details(child, snapshot.get("blocker_titles", {}),
                                       snapshot.get("blocker_states", {}), labels(child))
            if blockers:
                item = dict(number=child["number"], title=child.get("title", ""),
                            blockers=blockers, clearsIt=owner_role(child))
                blocked_children.append(item)
                details.extend(b for b in blockers if b not in details)
                if blockers[0]["number"] is None:
                    needs_blocker.append(dict(epic=epic["number"], number=item["number"],
                                              title=item["title"], clearsIt=item["clearsIt"]))
            linked = child["closedByPullRequestsReferences"]
            if linked["pageInfo"]["hasNextPage"]:
                raise ValueError("Incomplete linked pull requests")
            for pr in linked["nodes"]:
                if pr.get("repository", {}).get("nameWithOwner", R) == R:
                    prs[pr["number"]] = pr
        for pr in prs.values():
            if pr["mergedAt"]:
                age = (now - datetime.fromisoformat(pr["mergedAt"].replace("Z", "+00:00"))).total_seconds()
                if 0 <= age < timedelta(days=1).total_seconds():
                    buckets[23 - int(age // 3600)] += 1
        closed = sum(child["state"] == "CLOSED" for child in children)
        rows.append(dict(number=epic["number"], title=epic["title"], state=epic["state"],
                         closed=closed, open=len(children) - closed, priority_order=index,
                         open_prs=sum(pr["state"] == "OPEN" for pr in prs.values()),
                         merged_last_24h=sum(buckets), merges_per_hour=buckets,
                         blockers=[c["number"] for c in blocked_children], blocked=bool(details),
                         blockerDetails=details, blockedChildren=blocked_children))
    data = {"epics": rows, "needsBlocker": needs_blocker}
    body = ["# Slipgates: epic dashboard", "",
            f"_Updated {now.astimezone(PACIFIC):%Y-%m-%d %H:%M} PT, generated from epic labels, sub-issues and #696._",
            "", "| Epic | Closed/total | Open PRs | Merged (24 h) | Blockers |", "|---|---|---|---|---|"]
    for row in rows:
        title = re.sub(r"([\\|[\]`*_])", r"\\\1", html.escape(row["title"])).replace("\n", " ")
        blocked = ", ".join(f"#{n}" for n in row["blockers"]) or "-"
        body.append(f'| [{title}](https://github.com/{R}/issues/{row["number"]}) | '
                    f'{row["closed"]}/{row["closed"] + row["open"]} | {row["open_prs"]} | '
                    f'{row["merged_last_24h"]} | {blocked} |')
    if "stats" in snapshot:
        data["stats"] = snapshot["stats"]
        body.extend(["", "## Statistics"])
        for name, stats in data["stats"].items():
            counts = stats.get("issues", {}).get("counts", {})
            body.append(f"**{name}**: {counts.get('resolved', '?')}/{counts.get('total', '?')} issues resolved; "
                        f"{stats.get('merges', {}).get('last_24_hours', '?')} merges (24 h); "
                        f"{stats.get('commits', {}).get('total', '?')} commits on main.")
            body.extend(stats.get("unavailable", []))
    return data, "\n".join(body) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json-output", type=Path, default=Path("dashboard-data.json"))
    parser.add_argument("--body-output", type=Path, default=Path("dashboard.md"))
    parser.add_argument("--write", action="store_true", help="Update only issue #755's body")
    parser.add_argument("--previous", type=Path, help="An earlier roadmap.json: its stats are the last good values for a failed commits/CI read")
    args = parser.parse_args()
    previous, previous_at = None, None
    if args.previous:
        try:
            earlier = json.loads(args.previous.read_text(encoding="utf-8"))
            previous, previous_at = earlier["stats"], earlier.get("updatedAt")
            if not isinstance(previous, dict):
                previous = previous_at = None
        except (OSError, ValueError, KeyError, TypeError, RecursionError):  # RecursionError: a file nested too deep for json.loads
            pass  # no usable earlier file: failed reads stay Data unavailable
    try:
        data, body = generate(read(previous, previous_at))
    except (subprocess.CalledProcessError, OSError, ValueError, KeyError, TypeError) as error:
        reason = (str(error) if isinstance(error, ValueError) else f"Repository read failed ({type(error).__name__})" + (f": {failure_detail(error)}" if isinstance(error, subprocess.CalledProcessError) else ""))
        data, body = {"error": reason, "epics": []}, f"# Slipgates: epic dashboard\n\nData unavailable: {reason}\n"
    args.json_output.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    args.body_output.write_text(body, encoding="utf-8")
    if args.write:
        current = json.loads(run("gh", "api", f"repos/{R}/issues/755"))["body"] or ""
        stamp = r"^_Updated [^\n]*$"
        if re.sub(stamp, "", current, flags=re.MULTILINE).strip() != re.sub(stamp, "", body, flags=re.MULTILINE).strip():
            run("gh", "api", "--method", "PATCH", f"repos/{R}/issues/755", "-f", f"body={body}")
    print(f'Data unavailable: {data["error"]}' if "error" in data else f'Generated {len(data["epics"])} epics.')


if __name__ == "__main__":
    main()
