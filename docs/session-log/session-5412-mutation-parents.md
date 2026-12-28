# Session 5412 — The mutation filer keeps one issue per area and no parent

The maintainer asked for the permanent per-lane tracking issues (#4690 rust, #4691 frontend) to go: they serve no purpose. Both were closed by hand, and the filer would have reopened them on the next new survivor.

`scripts/file-mutation-survivors.mjs` now files one issue per area (a Stryker module or a Rust file) under the same titles as before, and GitHub's list of issues is its only state. An area with an unaccepted survivor has an open issue listing it; an area without one has its issue edited and closed, from a complete run only. The parent body, its two marker blocks, the area-to-number map, the known/new/resolved diff, the first-seen dates and the pre-#3788 id migration went with it.

Decisions:

- **The body is rewritten only when its list changes.** The run link at its foot is left out of the comparison, so it names the run the list last changed in, which is the commit the line numbers belong to.
- **`--max-children` and its derivation are deleted.** The filer job failed in three runs of `scheduled-deep-checks.yml` ever (30794686024, 43741366822, 51623289769). The logs of the last two show `--require-input`; the first's has expired, and the workflow comment this PR replaces gave the same cause. The cap never fired. The number of enrolled modules stays, as what makes a frontend run complete.
- **A truncated `mutation.json` now counts as a missing report.** It was skipped by the parser but counted as present, so a full set with one truncated file could have closed that module's issue.
- **The body length cap is deleted.** It was for the parent. The largest areas today are vault-import (703 mutants) and `reconciliation_oracle.rs` (62,716 characters of mutant names), and each fits GitHub's 65,536 with every mutant surviving.
- **The self-test is a node test**, as the two sibling filers have it (`scripts/file-mutation-survivors.test.mjs`, run by `lint`), so its prek hook went and `HOOK_CAP` is one lower. It runs the script as a process against a `gh` stub that keeps a list of issues, and reads the issues back.

Trap: `gh issue list` is GraphQL, which a cloud session refuses. The dry run on real data put a `gh` shim first on `PATH` that answers `issue list` from `gh api search/issues` and refuses everything else.

Red first, against the old script with `--children` added to its arguments: a third issue was filed (the parent), #4690 was reopened, a closed area issue the parent did not record was adopted but a parent was filed beside it, and an open one with no survivor was left open. On the new script, each branch of the plan, the lane filter, the completeness rule, the accepted filter and the dry run was broken once, and each reddened its test.

Dry run on the merged frontend report of run 52257289765: edits to #7977 (page-paste), #7976 (html-paste), #7978 (remote-patch) and #5966 (token-ids), nothing else, with the same 132 findings those issues list.

Review: the `gh` stub listed closed issues whatever `--state` said, so asking GitHub for open issues only, which would file a duplicate of every closed one, kept every test green. The stub now filters as `gh` does. The reviewer's other note, a model name in the commit trailer, is the attribution line the harness adds, and stays.
