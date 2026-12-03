`stats.collect(run)` reads confirmed-public repos only, with one shared 60-request cap. Cheap reads (totals, commits, CI runs) go first for
both repos; pull-request and closed-issue pagination goes last, so it can only starve itself. `--previous roadmap.json` supplies the last good
commits, CI and merge-count values when a read fails; they carry `stale_since`. The dashboard text says `Stale: ... last good value from <time>`,
and the Pages site shows a `Stale` badge on the Commits and Pull requests merged tiles with the same time (a carried value is never shown as fresh).
`--previous` is checked: a value that is not plain finite JSON (a NaN, say) is ignored, and `stale_since` is kept only if it is a timestamp
(else the file's own update time, else the fixed phrase `an earlier run`), so no other text reaches the page or the markdown. Commit paging is
capped at 10 pages of 100 per repo (`COMMIT_PAGES`); past the cap the commit total still shows, the per-day series is left out and says why.
Missing, private or incomplete sources omit fields with `Data unavailable`; they never become zeros.
Malformed repository summaries are isolated: that repository reports a bounded `Data unavailable` reason,
or retains checked previous values labelled Stale with their original time; other repositories and epics survive.
Daily buckets use Pacific dates; 48 hourly buckets include this hour, with explicit DST offsets.
PRs/builders/receipt families cover 30 calendar days. Receipts match each PR's exact head.
Only receipts with authorAssociation OWNER, MEMBER or COLLABORATOR count; missing or other values do not.
Ready latency uses the earliest `ready` label, median and nearest-rank p90, with sample count.
CI latency is the median run-start to update time of successful runs in the latest 100 completed main `ci.yml` runs named `CI`.
With fewer than three eligible successes, it includes failures too; cancelled and other conclusions never count.
The sample count reflects the selected runs; no eligible runs uses the existing `Data unavailable` path.
Merge tiles (per hour, per day, rolling 1 h/24 h/7 d, opened per day) come from GraphQL search `issueCount` aliases, two requests per repo however
long the PR history is; median time to merge is from one light page of the latest 100 merged PRs (a sample, not all 30 days). Builders, review
receipts and ready latency still need the full 30-day PR history, read last with what budget is left. The day request also counts the PRs
updated in 30 days (one alias, no extra request); when that needs more pages of 50 than the budget has left, the read is not started and the
reason says so (`Data unavailable: <repo> pulls: N pull requests updated in 30 days need M requests`). If it is cut short only those are
`Data unavailable`, never the merge tiles. The merge counts run before the commit paging, so commit volume cannot starve them. A failed merge-count read keeps the last good value (`--previous`), labelled stale.

Planned epic children include unique public descendants through three sub-issue edges.
Breadth-first traversal seeds each epic's visited set with its root; shared adjacency
is cached, not shared visitation, so nested epics retain independent rollups.
Private nodes and `is_followup` containers are excluded before traversal.
Every page and required issue/labels/PR/blocker connection must be complete.
Boundary nodes are queried too: an unseen eligible child beyond three edges raises
`ValueError`/Data unavailable, never a successful truncated total. The flat children
and generated JSON/Markdown schemas, blocker precedence and previous-data paths stay unchanged.
