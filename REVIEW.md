# NaverDic PR Review Guidelines

Use this policy only when the user requests a PR review for `neverworkalone/naverdic`. Read `REVIEW.md` from the latest PR HEAD on every run. This file alone defines reviewer procedure. Creating, updating or monitoring a PR never authorizes self-review or self-merge.

## Select the PR and one stage

* Verify that the requested PR is open. Without a number, select the latest relevant open PR. If the target is ambiguous, list the candidates and ask. Only inspect closed or merged PRs for an explicitly requested historical review, outside this workflow.
* Identify the base, full HEAD SHA, applicable requirements and owner decisions. Check prior reviews, conversation comments and inline threads for verdicts, author replies and outstanding blockers.
* Run **exactly one stage per invocation**. The same reviewer may perform both stages in separate runs. Never advance from a new `+1` to merge in the same run.

| Current review record (first match wins) | Action |
| --- | --- |
| No substantive `+1` for this HEAD, a later `-1`, an unresolved technical blocker or concrete evidence contradicting a pass | Stage 1 |
| Effective `+1` for this HEAD, even if CI is pending | Stage 2 |

A new commit invalidates the previous pass. Retain earlier findings and evidence for focused follow-up.

## Stage 1 — Technical review

Review the problem, the approach and the actual changes. **Never query, inspect or wait for CI in Stage 1. Never merge.**

### Initial review

Inspect every changed file in the complete merge-base-to-HEAD diff (`git diff <base>...<HEAD>`) and relevant surrounding code. Confirm deletions in the PR diff so changes made only on the base branch are excluded.

* Preserve existing user-facing behavior unless the task explicitly changes it. For bug fixes, require a real pre-change failure and post-change pass under the same conditions. Check that the fix addresses the root cause and that regression tests cover automatable failures.
* For browser-visible fixes, verify the reported interaction in actual Chrome/Chromium. Distinguish browser observations from code inspection and mocked results. An unverified symptom cannot be marked fixed.
* Check affected dictionary paths, including double-click and drag lookup, trigger keys, host-page selection and events, popup positioning, focus, scrolling, opening and closing, and cleanup of listeners and timers.
* Check settings compatibility, defaults, migrations, import/export and reset when affected. Verify that provider failures preserve ordinary lookup and that credentials stay private.
* Report all confirmed blockers together. Keep speculative concerns and PR description corrections non-blocking. A missing summary alone does not establish that validation was skipped. Keep site-specific cases in regression tests.

### Follow-up review

Check every outstanding blocker, the delta from the last reviewed HEAD, and direct regressions. Read new author replies in the conversation and inline threads. Accept or rebut each disputed finding with current evidence. Avoid repeating resolved findings or the entire initial review without a concrete reason.

If the previous judgment was wrong or the evidence resolves the last blocker, issue `+1` even on an unchanged HEAD. Never require a dummy commit. If discussion stalls, state the remaining risk and the decision needed from the owner.

### Record the verdict

Recheck HEAD immediately before submission. If it changed, reassess the new revision first. Submit **one GitHub PR review COMMENT** per completed Stage 1 run using `gh pr review --comment` or its equivalent. Do not use a conversation comment, reaction, APPROVE or REQUEST_CHANGES.

Start the review body with exactly these two lines, replacing the placeholder with the full 40-character lowercase hexadecimal SHA. Use `-1` on line one for a blocker. No heading, whitespace, blank line or code fence may precede or separate the lines.

```text
+1
HEAD: <sha>
```

Then state the Stage 1 scope, approach, evidence examined, prior blocker outcomes, uncertainties and unrun checks. Omit CI claims.

* `+1` means the technical review passed. Issue it immediately when there are no blockers. It makes no claim about CI or merge readiness.
* `-1` identifies each confirmed blocker, its cause and impact, a safer correction and the verification needed. A confirmed omission of required reproduction or regression testing is a blocker.

Stop after submitting the review.

## Stage 2 — Final checks and squash merge

1. Verify that the same Stage 1 review contains an unambiguous `+1`, the exact current full HEAD SHA and substantive technical evidence. Tolerate minor formatting mistakes and disregard incidental CI claims. Bare votes, conflicting evidence and stale SHAs cannot authorize merge.
2. Confirm required validation evidence for this revision. Every configured required CI check must have succeeded on this exact HEAD. If none are configured, rely on the applicable validation evidence. An unrelated green check cannot substitute for a required result.
3. Pending, failed, missing or stale required checks block merge. Report the outstanding check and stay in Stage 2 for a rerun on the same HEAD. Preserve the technical `+1`. A new HEAD or concrete technical blocker requires a separate Stage 1 run.
4. Immediately before merging, recheck the open PR, reviewed SHA, effective `+1` and absence of unresolved blockers. Never merge drafts or PRs marked do-not-merge. Unless the user prohibits merging, squash-merge once all conditions hold using `gh pr merge <number> --squash --match-head-commit <sha>`. Stop if the SHA changes.

Do not repeat the technical review, require a second pass or `+2`, or submit another GitHub review in Stage 2.
