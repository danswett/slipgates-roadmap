# slipgates-roadmap
Slipgates roadmap: epic progress, published to roadmap.slipgates.com

Completion percentages and progress bars measure planned epic child slices only,
not the repository-wide issue count. Follow-up debt is a separate tile: open
items, items opened in the last 7 days, and oldest age in whole days. The existing
case-insensitive `Follow-up` / `Follow-ups` title prefix identifies debt; those
issues are excluded from planned slices even when attached to an epic. An open
follow-up issue with a task list contributes its unchecked items (including
rolling epic/area checklists); an unstructured issue contributes one item.
Item ages and the rolling window use the containing issue's creation time,
not an inferred checklist-item date. Missing debt data says Data unavailable.
The existing batched issue totals query supplies debt fields and pages within
the same shared request budget; no per-issue debt requests are made.

Public agent-bridge epics, commits, issues and merge/throughput statistics are
computed inside the scheduled Pages workflow, independently of any fleet VM.
Pages refreshes at minutes 3/18/33/48; manual dispatch remains available.
The token-free build refuses invalid/expired roadmap data instead of replacing
the last good site with an unavailable page.

Every published input has a source timestamp in `freshness.json`. The separate
Roadmap freshness workflow runs at minutes 11/26/41/56 and after Pages, fails
when any input is missing/invalid or older than 45 minutes, and creates,
updates/reopens or closes one `Roadmap data stale` issue without comments.
Tile badges use the same 45-minute threshold, including while a page stays open.
GitHub schedules are best-effort: this removes the VM single point of failure
for public data, not GitHub's scheduler as a shared dependency.

People, cost and the counts-only export of private slipgates-fleet still come
from the fleet producer. Its private counts cannot be replaced with this
repository's scoped workflow token; no new credential is provisioned here.
Old valid counts retain their original timestamp and a Stale badge, not a
fresh zero. SRE owns producer/roster credential provisioning and watchdogs.

`python tools/epic-dashboard/repo_dashboard.py` writes `dashboard.md` and `dashboard-data.json`;
`--write` updates only agent-bridge #755's body, ignoring timestamp-only changes.
Uses public epic labels, sub-issues, linked PRs and #696 order, then priority labels,
through the caller's repository credential in `gh`; no Project access or new secret.
Read errors yield visible `Data unavailable` and JSON `error`, exit 0; write errors fail.
Run `python -m unittest discover -s tools/epic-dashboard -v`; Windows Python needs `tzdata`.

## Order and movement

The one order source is [agent-bridge #696](https://github.com/danswett/agent-bridge/issues/696),
not `backlog/backlog.md`; choosing the source is a Chief/owner decision.
A `<!-- roadmap-order -->` / `<!-- /roadmap-order -->` block takes precedence:
each line contributes its first reference only, if it is an open public epic.
Otherwise the first Rank | Epic table under `## Current order` supplies the first
reference in each Epic cell; earlier orders and later tables are ignored.
Non-epics and closed epics are recorded in
`order.ignored`; unranked epics follow priority labels, then issue number.
The latest valid `Order confirmed YYYY-MM-DD by ...` line supplies the confirmation
date (never the by text). Dates beyond tomorrow Pacific are ignored. Missing or
seven-day-old confirmations warn; without confirmation the Pacific edit time is shown.
Moving means a child closed within 24 hours; this week is the rolling seven days.
Stalled means open children and at least three days without a child close or
linked PR merge (or an epic at least three days old that never moved).
Bars move only when planned children close: builders should put `Fixes #<child>`
in PRs. Empty epics say No children. Missing/invalid movement fields say
Movement unavailable on that card, without hiding epic progress.

## Active work

One additional bounded GraphQL query reads public agent-bridge open PRs (100),
today's Pacific merges (100) and needs-owner issues (50). Totals and truncation
are kept (`ownerTotal`/`ownerTruncated` cover the issue search). Titles and reasons
scrub bridge IDs, 16/32-hex tokens, machine names and VM tokens before storage.
Only number/title, timestamps, status inputs, epic numbers and owner reasons survive;
authors, branches, bodies, commit messages and reviewer logins are discarded.
Bodies supply only the existing Clears-it/Blocked-by grammar (80-character reasons).
Needs you combines deduplicated Owner blockers, owner-flagged PRs and needs-owner
issues: five rows then Show all. Private blockers have no link or identifying text.
A failed active read carries a validated previous activeWork with its original
Stale time; otherwise only this panel says Data unavailable. It never blocks
`--require-data`, hides epics or changes the generated issue dashboard body.

Panel order is Needs you, epic list, In flight, then Landed today. In flight is
collapsed on phones and initially open on wide screens; it groups PRs by ranked
epic, then unlinked. Non-drafts and drafts updated less than 24 hours ago appear.
Primary chips, first match: Merge conflict (CONFLICTING/DIRTY), CI red
(FAILURE/ERROR), Armed (auto-merge enabled), CI running (PENDING/EXPECTED/no
rollup), In review (SUCCESS). Draft and Held (hold label) are extra chips.
Stalled means updatedAt is at least two hours old and the PR is not armed;
updatedAt is only a proxy for activity, not proof that nobody is working.
Within groups: conflict, red, stalled, running, review, armed, then oldest update.
The 30-second public poll recomputes age/stalled even on an unchanged snapshot
and preserves disclosures/focus. Landed today uses the Pacific calendar day at
view time (not collection day), newest first, with Pacific merge times.
An escaped, allowlisted data attribute seeds the clock from the build if live
reads fail or lag; it contains no unrecognised clearing roles or private blocker IDs.

Blockers come from GitHub's blocked-by relation first, then issue-body lines:
```
Blocked by #55, #12: waiting on the roster and reply path
Clears it: Engineering
```
Every reference on a `Blocked by` line is listed; a trailing reason is capped at
80 characters, otherwise the blocker title is used. `Clears it` accepts only
Engineering, Quality, Product, SRE, Creative, Migration or Owner; otherwise Unassigned.
Only agent-bridge blocker titles/reasons are published; other repositories use
`private item` for both (including qualified body references); no private blocker endpoint is queried.
Each epic adds `blocked`, `blockerDetails` and `blockedChildren`; each detail has
`number`, `title`, `reason`, `clearsIt`. Children include `number`, `title`, `blockers`,
`clearsIt`. Existing `blockers` child-number arrays remain compatible. Any blocked
open child blocks the epic; closed children do not. Label-only `blocked` or
`status:blocked` children say `No blocker recorded` and appear in top-level
`needsBlocker` (`epic`, `number`, `title`, `clearsIt`) for source correction.
Only agent-bridge children contribute; cross-repository sub-issues are excluded.
Epic badges name the first recorded cause and expand to every blocked child,
its full blocker reason and clearing role. Label-only blocks say No blocker
recorded and appear in Needs a blocker; private causes have no public issue link.
The standalone Blockers card lists only public numbered causes with known clearing
roles. Unknown/private causes and missing roles stay in existing epic details.
If all blocked entries are filtered it says No named blockers; only a valid clear
list says No blockers. The Needs a blocker panel is unchanged.

Pages runs D1 (including D4 statistics) with its read-only token in the separate,
continue-on-error data job; only `roadmap.json` reaches the token-free static build.
The page shows agent-bridge epics and totals with the data's `updatedAt` time.
Missing, invalid or older-than-15-minute data renders Data unavailable; missing
statistics are explicitly unavailable, never zero. No write to #755 is made.
Fleet contributes only `fleet-counts.json` from this public repo's `fleet-counts`
branch, fetched without credentials. A separate private producer owns publication;
the public build never reads private content or holds its publication credential.
The required 45-key schema is `schema: 1`, UTC `generatedAt`, `issuesOpen`,
`issuesResolved`, `commits`, `prsMerged24h`, `prsMerged14d`, `mergeHour00`-`23`
and `mergeDay00`-`13`. Counts are integers 0-100000000; totals must sum their bins.
An optional `prsMergedTotal` uses the same integer bounds. The merged-PR tile sums
it with agent-bridge's public `stats` field `prsMergedTotal` (GitHub's all-time
merged-only count), including both 24-hour counts. Without the fleet total it
explicitly says agent-bridge only; a validated response lacking `prsMergedTotal` adds
"fleet total absent from this public response". A present zero is included normally.
Without the public total it says Data unavailable.
Bins are completed UTC hours/days, oldest first. A missing, invalid, future-dated
over one minute or over-two-hour-old file shows Fleet counts unavailable only in
that panel. No private text or rejected payload is rendered or logged.
The branded header, hero, totals and epic cards follow the approved #1897 design.
Epic cards show child progress, open children, blockers, open PRs and 24-hour merges,
in the generator's #696-then-priority order. Invalid epic details show Data unavailable.
Missing live people counts remain explicitly unavailable;
30-day authors and review families are not presented as people at work.
People counts come only from public `people-at-work.json` on `fleet-counts`,
fetched without credentials. Exactly `schema: 1`, UTC `generatedAt`, and integer
`builders`/`reviewers` from 0 to 1000 are accepted. Missing/invalid files, extra
keys, times over one minute ahead or over 15 minutes old show Data unavailable.
At view time the browser fetches four fixed public aggregate files without credentials
or referrers, disallows redirects, and enforces 10 seconds and 64 KB per response.
The same schema validators run in Node and the browser. Valid counts older than
15 minutes keep their producer time with Stale; invalid, blocked or timed-out
reads retain values validated in this page view with Stale and their source age.
Only a tile with no good read yet shows its fallback or Unavailable. A later valid
read clears the failed-read Stale mark. Fleet totals in the
merged tile use the same validated view-time response. Its public and fleet
components have separately labeled source times and Stale badges, so a fresh
fleet read cannot make old public HTML look current. Visible pages poll every 30 s
without reloading: public tiles, charts and epics use `live-data/roadmap.json`;
people, private fleet aggregates and cost use their existing public aggregate files.
Each request has `?t=<epoch>` AND `cache: no-store`; age labels use the data's
original timestamp, never the fetch time. Failed public reads preserve dated values.

The fourth fixed file is `fleet-inflight.json`, beside `fleet-counts.json`,
`people-at-work.json` and `cost.json`. It is counts only, labelled Private
slipgates-fleet work (counts only). Exact keys: schema 1, UTC generatedAt, open,
draft, conflict, ciRed, ciRunning, inReview, armed, stalled; integers 0-100000.
The five primary status counts sum to open minus draft; stalled cannot exceed open.
Unlike the other aggregates, missing/invalid/blocked data, over-one-minute-future
or over-two-hour-old counts become Private fleet work: counts unavailable in
this tile only; no retained count is used after a failed read. An open page
expires the tile at the age boundary even without a new response. Fetches use
10 seconds, 64 KB, no credentials/redirects, cache busting and no-store.
The private producer is not changed here and requires SRE/Chief admission;
until it publishes this file, counts unavailable is expected.
A carried commits or merged value (`stale_since`) keeps its Stale badge and last good
time after a live refresh. A refresh replaces a chart, epic or blocker subtree only
when its markup digest (`data-sum`) changed, keeping open disclosures and focus. A
valid newer snapshot rebuilds a page that was built unavailable, without reloading.
The CSP permits only same-origin scripts and connects only to
https://raw.githubusercontent.com/danswett/slipgates-roadmap/fleet-counts/ and
https://raw.githubusercontent.com/danswett/slipgates-roadmap/live-data/.
Freshness is checked every second and on page/visibility resume; returning from
the back-forward cache also rereads the public files. Build validation is unchanged.
Without JavaScript or if the module fails to load, the last built counts retain
their producer Updated at time and a permanently visible Stale badge.
The private producer counts working SG Builder/Worker and SG Reviewer sessions,
plus idle/waiting sessions whose state changed within 30 minutes. State-change
time is a proxy for activity, not a true last-activity time; leads are excluded.
Names, nodes, machines, titles and paths never reach this file or the page.
Tokens and self-hosted fonts are the approved agent-bridge brand assets (OFL in
`site/fonts`); the stylesheet follows the Creative board.
Chart cards use the latest 24 hourly merges and 14 Pacific daily merge buckets,
with native tables, a current-hour dot, highlighted today, median merge and main CI times.
Missing or invalid chart fields show Data unavailable independently, never invented zeroes.
System light/dark, increased contrast and Windows forced colours retain readable
text, chart marks, progress fills and keyboard focus. Increased contrast promotes
secondary text and boundaries to the primary ink; reduced motion stops chart/bar
animations and the blocker disclosure transition. Bars and progress gradients use
stronger Bridge tints to meet 3:1 contrast without replacing the approved brand tokens.
`node --test` includes the rendered theme checks using installed Edge on Windows
or Google Chrome on Linux (`ROADMAP_BROWSER` overrides the executable).
Run `node --test --test-concurrency=1 site/designed.browser.mjs` for 390/820/1180/1376px
rendered checks with installed Edge, or set `ROADMAP_BROWSER` to a Chromium binary.
`ROADMAP_SCREENSHOTS` saves the checked states; no browser-test dependency is needed.
Empty epics say No slices planned without a percentage or bar. Missing people
counts share one muted note; diagnostics stay in stderr, not the unavailable page.
The footer distinguishes excluded private epics from the public fleet counts.
Cron refreshes every five minutes, best effort; the page shows its Pacific update time.
SRE manages the custom domain. Validate with `pwsh -File quality/run.ps1` (Node, Python and actionlint).

`Live roadmap data` accepts `repository_dispatch` type `roadmap-refresh` and
refreshes JSON only, with a 15-minute cron backstop and no Pages deployment.
Like the Pages build, it passes its last successful run's `roadmap-live-data`
artifact as `--previous` (best effort), so a failed read carries the last good value
labelled Stale. The Pages build uses `--require-data`: an unavailable build fails
before deploy and the last good page stays live.
Collection is read-only; a separate repo-scoped publisher updates `live-data`.
Cross-repo event senders are NOT wired: neither source repo's workflow has an
approved roadmap-scoped App route, and their GITHUB_TOKEN cannot dispatch to
another repo. Chief/SRE must admit an existing installation with roadmap Contents
write before adding push-to-main / merged-PR / closed-issue senders. No new secret
is assumed. The 1-2 minute event target is conditional on that authorization and
GitHub queue/CDN behavior, not an SLA. No relay endpoint is added.
