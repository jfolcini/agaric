# Session 4727 — skill split, stage 2: design-feature

Set out to add `design-feature`, the step before an issue exists: it turns a maintainer's idea into a `plan` issue that `ship-issue` or `batch-issues` can execute. Stage 2 of the split the maintainer approved on 2026-12-09; it builds on stage 1's `agaric-pr`, `ship-issue` and `review-branch` (session 4725) and matches their shape: numbered steps, each with a done condition.

## Decisions

- `disable-model-invocation: true`: the skill files an issue, so only the user starts it. Per the Claude Code skills docs, that flag also keeps its description out of Claude's context; `user-invocable: false` would do the opposite.
- The interview defers to AskUserQuestion's own schema for its limits instead of copying the numbers, which would rot.
- Questions only building can answer go under *Left to building*, not *open questions*: `agaric-pr` § Premise check treats a `plan` issue as ready only once its open questions are answered.

- After stage 1 merged (#7350), `ship-issue` and `batch-issues` each gained one line pointing an idea with no issue yet at `design-feature`.

## Validation against #7214

A subagent read #7214, its comments, the PRs that built it (#7215 to #7313) with their reviews and commits, and the canvas session logs; I re-checked the quotes the fixes below rest on. Each finding, and what changed:

- **Codecs planned for 0b moved to 1a, and `formatRect` and `formatEdge` still reached review with no caller** (#7224, #7228, #7237). Step 5: a slice adds code together with its first caller.
- **Keyboard selection moved from slice 11 to slice 4 during the 2b review, breaking the plan's own rule that a pointer action ships with its keyboard twin.** #7237 and #7260 shipped without a keyboard path, and slice 4 took two PRs (#7265, #7273). Step 5: after writing, check that no slice breaks a rule of the plan.
- **"Copies shape, colour and size" sat only in the UX section, and slice 8's first build missed it** (#7269). **No slice owned following a link in a card, and it surfaced after every box was ticked** (#7311). Step 5: every rule from the other sections sits in the bullets of the slice that implements it.
- **Once Tab walked the cards, the toolbars had no keyboard path** (#7273, blocking), and the first answer, Alt+F10, is owned by GNOME. Step 3: walk each flow by mouse, keyboard, touch and screen reader before the last round.
- **Fit on Shift+1 became `1`** (`match.ts` reads Shift+1 as `!`, #7228). **`WithOps<()>` binds to `never`** (#7230). **`markdown_paste.rs` was a reader the PageRead table missed** (#7224). **"Open in outline" clashed with the headings sheet's name** (#7279). **The tablet hold menu re-solved what `use-block-touch-long-press.ts` already solves** (#7312). Step 2 now lists readers and writers, the bindings, precedents and locale strings.
- **The caps rose from 1,000 to 5,000 mid-build, which left the plan's figures wrong** (session 4654). Step 5: cite limits by their constant's name.
- **Builders kept the plan current** ("Merged in #N", deviations, moved slices), but nothing asked them to. **The plan said the last slice closes it, but #7311, which completed slice 13, and #7312 after it both said `Refs`, and the issue was closed by hand.** Step 5: the plan states both conventions for its slice PRs.
- **The spike (#7212) came first, and its caveats became risks R1 and R2.** Kept: step 2's spike for a choice that turns on a measurement.
- **The adversarial check at a pinned commit, with *verified* markers**, is claimed in #7214. No session log confirms how it ran. Kept as step 4's second half.
- **Only building could show these:** the abandon rule's undo (#7246, three rounds, then #7278), the caret race (#7257), stripped list markers and multi-line paste (3a), and the view-switch save race (#7265). The skill stops at these on purpose.

The skill is silent on these, and the docs listed by each are where they belong:

- **Slice claims, a duplicate 0b build, and slices handed between sessions:** `agaric-pr` § Claiming.
- **Stacked slice branches:** `batch-issues` pitfalls.
- **#7308 merged before the Android launch its merge condition named.** The maintainer merged it, so the skill only asks that the condition be stated.
- **The estimate of 18 PRs against about 26 actual:** an estimate, not a defect.

## Checks run

- Red for skill text, as `ship-issue` step 3 gives it: a broken link in the staged skill made `prek run md-link-targets` report `../agaric-pr/SKIL.md`; restored on exit.
- A reviewer subsession ran `/review-branch` against the stage-1 base and reproduced the red. It also passed `prek run --files` and `--hook-stage manual` over both files, and confirmed each quote above through `gh api`. It made two findings, both fixed:
  - **Step 5 stated the rule-to-slice check three times.** The duplicate clause is gone.
  - **This log blamed #7308 for the missing `Closes`.** The slice PRs that merged after it, #7311 and #7312, said `Refs` too.
