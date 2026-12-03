"""Generate #755 and shared JSON from public repository issues, never Project data."""
import argparse
import html
import json
import re
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from stats import collect
from followups import is_followup
from active_work import collect_active

R = "danswett/agent-bridge"
PACIFIC = ZoneInfo("America/Los_Angeles")
FIELDS = ("number title state body createdAt closedAt updatedAt repository{nameWithOwner} labels(first:100){pageInfo{hasNextPage} nodes{name}} "
          "blockedBy(first:100){pageInfo{hasNextPage} nodes{number title state repository{nameWithOwner}}}")
PAGE = "pageInfo{hasNextPage endCursor} nodes"
ROOT = 'repository(owner:"danswett",name:"agent-bridge")'
REFERENCE = re.compile(r"(?:(?:https://github\.com/)?([\w.-]+/[\w.-]+)(?:/issues/|#)|#)(\d+)")
ROLES = {"Engineering", "Quality", "Product", "SRE", "Creative", "Migration", "Owner"}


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


def nodes(query, path):
    pages = json.loads(run("gh", "api", "graphql", "--paginate", "--slurp", "-f", f"query={query}"))
    result = []
    for page in pages:
        if page.get("errors"):
            raise ValueError("GitHub query failed")
        connection = page["data"]
        for key in path:
            connection = connection[key]
        result.extend(connection["nodes"])
    return result


# One sub-issue's selection: its fields and the pull requests that close it.
CHILD = ("{" + FIELDS + " closedByPullRequestsReferences(first:100,includeClosedPrs:true){"
         "pageInfo{hasNextPage} nodes{number state mergedAt repository{nameWithOwner}}}}")
BATCH = 6  # epics per request: the workflow token allows 1,000 requests an hour, so requests, not nodes, are the cost


def batched_children(epics):
    """Each epic's first page of sub-issues, BATCH epics per request; None where there is another page."""
    first_pages = {}
    for start in range(0, len(epics), BATCH):
        chunk = epics[start:start + BATCH]
        aliases = "".join(f'e{epic["number"]}:issue(number:{epic["number"]}){{subIssues(first:100){{{PAGE}{CHILD}}}}}'
                          for epic in chunk)
        answer = json.loads(run("gh", "api", "graphql", "-f", f"query=query{{{ROOT}{{{aliases}}}}}"))
        if answer.get("errors"):
            raise ValueError("GitHub query failed")
        found = answer["data"]["repository"]
        for epic in chunk:
            page = found[f'e{epic["number"]}']["subIssues"]
            first_pages[epic["number"]] = None if page["pageInfo"]["hasNextPage"] else page["nodes"]
    return first_pages


def read(previous=None, previous_at=None):
    epics = nodes(f'query($endCursor:String){{{ROOT}{{issues(first:100,after:$endCursor,'
                  f'labels:["epic"],states:[OPEN,CLOSED]){{{PAGE}{{{FIELDS}}}}}}}}}',
                  ("repository", "issues"))
    first_pages = batched_children(epics)
    for epic in epics:
        epic["children"] = first_pages[epic["number"]]
        if epic["children"] is None:  # more than one page of sub-issues: this epic is read page by page
            epic["children"] = nodes(
                f'query($endCursor:String){{{ROOT}{{issue(number:{epic["number"]}){{'
                f'subIssues(first:100,after:$endCursor){{{PAGE}{CHILD}}}}}}}}}',
                ("repository", "issue", "subIssues"))
    priority = json.loads(run("gh", "api", "graphql", "-f",
                              f"query={{{ROOT}{{issue(number:696){{body lastEditedAt}}}}}}"))["data"]["repository"]["issue"]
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
    return {"epics": epics, "priority_body": priority["body"], "order_edited_at": priority["lastEditedAt"], "blocker_titles": titles,
            "blocker_states": states, "stats": collect(run, previous=previous, previous_at=previous_at)}


def epic_order(body, epics, edited_at=None, now=None):
    body, now = body or "", now or datetime.now(PACIFIC)
    public = {epic["number"] for epic in epics if epic.get("state") == "OPEN"}
    confirmed = []
    for line in body.splitlines():
        match = re.fullmatch(r"Order confirmed (\d{4}-\d\d-\d\d) by .+", line.strip(" *_>\r"), re.I)
        if match:
            try:
                date = datetime.strptime(match[1], "%Y-%m-%d").date()
                if date <= now.astimezone(PACIFIC).date() + timedelta(days=1):
                    confirmed.append(date.isoformat())
            except ValueError:
                continue
    block = re.search(r"<!-- roadmap-order -->(.*?)<!-- /roadmap-order -->", body, re.S)
    section = re.search(r"(?im)^## Current order\s*$([\s\S]*?)(?=^## |\Z)", body)
    table = re.search(r"(?im)^[ \t]*\|[ \t]*Rank[ \t]*\|[ \t]*Epic[ \t]*\|?[^\n]*\n((?:[ \t]*\|[^\n]*(?:\n|$))*)",
                      section[1] if section else "")
    ranked, ignored = [], []
    for line in (block[1] if block else table[1] if table else "").splitlines():
        if not block:
            columns = line.strip().split("|")
            if not line.lstrip().startswith("|") or len(columns) < 3:
                continue
            line = columns[2]
        found = [int(n) for n in re.findall(r"#(\d+)", line)[:1]]
        ignored.extend(n for n in found if n not in public and n not in ignored)
        candidates = [n for n in found if n in public]
        for number in candidates:
            if number not in ranked:
                ranked.append(number)
    return dict(source="#696 block" if block else "#696 table", editedAt=edited_at, confirmedOn=max(confirmed, default=None),
                ranked=ranked, ignored=ignored)


def movement(epic, children, prs, now):
    def at(value):
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    now = now.astimezone(timezone.utc)
    closed = [at(c["closedAt"]) for c in children if c["state"] == "CLOSED" and c.get("closedAt")]
    moved = closed + [at(p["mergedAt"]) for p in prs if p.get("mergedAt")]
    last = max((t for t in moved if t <= now), default=None)
    origin = last or (at(epic["createdAt"]) if epic.get("createdAt") else None)
    return dict(closed_24h=sum(0 <= (now - t).total_seconds() < 86400 for t in closed),
                closed_7d=sum(0 <= (now - t).total_seconds() < 604800 for t in closed),
                last_moved_at=last.isoformat() if last else None,
                stalled=any(c["state"] == "OPEN" for c in children) and origin is not None
                and (now - origin).total_seconds() >= 259200,
                empty=not children, unprioritised_open=sum(c["state"] == "OPEN" and not any(
                    re.fullmatch(r"priority:P[0-3]", label["name"]) for label in c["labels"]["nodes"]) for c in children))


def generate(snapshot, now=None):
    epics = public_epics(snapshot["epics"])
    now = now or datetime.now(PACIFIC)
    ordering = epic_order(snapshot["priority_body"], epics, snapshot.get("order_edited_at"), now)
    order = ordering["ranked"]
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
                         blockerDetails=details, blockedChildren=blocked_children,
                         **movement(epic, children, prs.values(), now)))
    data = {"epics": rows, "needsBlocker": needs_blocker, "order": ordering}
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
    previous, previous_at, previous_active = None, None, None
    if args.previous:
        try:
            earlier = json.loads(args.previous.read_text(encoding="utf-8"))
            if not isinstance(earlier, dict):
                raise ValueError("Previous roadmap must be an object")
            previous, previous_at, previous_active = earlier.get("stats"), earlier.get("updatedAt"), earlier.get("activeWork")
            if not isinstance(previous, dict):
                previous = previous_at = None
        except (OSError, ValueError, KeyError, TypeError, RecursionError):  # RecursionError: a file nested too deep for json.loads
            pass  # no usable earlier file: failed reads stay Data unavailable
    try:
        snapshot = read(previous, previous_at)
        data, body = generate(snapshot)
        data["activeWork"] = collect_active(run, public_epics(snapshot["epics"]), owner_role, body_blockers, previous_active)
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
