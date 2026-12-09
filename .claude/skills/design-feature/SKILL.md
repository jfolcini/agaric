---
name: design-feature
description: Turns a maintainer's feature idea into a `plan` issue that ship-issue or batch-issues can execute — restates the idea, looks the facts up in the code, interviews the maintainer in rounds, checks the design against Agaric's architecture rules, and files the issue as slices that each ship as one PR with the test lanes that can show their failure. Use when the user types /design-feature with an idea. It files an issue, so it starts only on that request.
disable-model-invocation: true
argument-hint: <idea>
---

# Design a feature

The idea is `$ARGUMENTS`. The output is one `plan` issue; nothing is built here. #7214 is the model: read its body before step 5. Work the steps in order, and finish each on its done condition before starting the next.

1. **Restate.** One paragraph: what changes, for which user, in what situation they hit today. Done when the paragraph names that user and the maintainer has confirmed or corrected it (it can be the first question of step 3's first round).
2. **Look the facts up.** Send subagents (Explore for read-only sweeps; in a cloud session, subsessions with `create_session` for a wide one) to find what the idea touches: components, hooks, stores, properties (`INTERNAL_PROPERTY_KEYS`, `property_definitions`), commands, MCP tools, the tests and e2e specs over them, and open or closed issues and PRs on the same idea (`gh api -X GET search/issues -f q='repo:jfolcini/agaric <terms>'`). Each fact cites a symbol or a number. Where a decision turns on a measurement (a library against our own code, a frame rate), build a throwaway spike on a branch and record its branch and commit; it never merges. Done when every question the code can answer has a cited answer, and what remains is the maintainer's to choose.
3. **Interview in rounds.** A round is a few related questions in one AskUserQuestion call, within the limits its schema states. Each question puts the recommended answer first, labelled `(Recommended)`, with its trade-off in the option's description; every option is one the facts from step 2 support. Build the next round on the answers. Without the tool, ask the round as a numbered list in one message and end the turn. Record each answer as a dated, numbered decision. Done when every open question is one that only building can answer.
4. **Check the architecture.** Hold the design against `AGENTS.md` § Key Architectural Invariants and § Architectural Stability. A new table, column, migration, op type, Zustand store, materializer queue, sync message or dependency, and any change to `AGENTS.md`, is its own question to the maintainer, with the property-based design (or the existing mechanism) as the recommended answer. Then have a subagent that did not write the design check each load-bearing claim against `origin/main` at a named commit; mark the claims it confirmed *verified*, and fix or drop the rest. Done when the design either adds none of those, or names each with the decision that approved it, and every claim the slices rest on is verified.
5. **Write the plan issue.** Mirror #7214's sections: maintainer decisions; scope (v1, after v1 ranked by value, deliberately not in v1); UX; data model; backend; frontend; testing rules; slices; risks. A slice:
   - ships as one PR that says `Refs #<plan> (slice <id>)`, and the last one closes the plan;
   - has an id, a title, a `batch-issues` model row (rote, easy, typical, toughest) and the slices it depends on;
   - leaves `main` releasable on its own;
   - pairs each pointer action with its keyboard twin, and names its touch behaviour, in the same slice;
   - names the lane that can show its failure (vitest, nextest, Playwright on the mock, the bridge with the spec in `REAL_BACKEND_SPECS`, or `e2e-tauri`), chosen by `AGENTS.md` § Testing invariants rule 5, with the e2e scenario in one line;
   - names what only a device or the maintainer can confirm, as its merge condition.

   Close the slice list with the parallel tracks, and the issue with the questions still open. Write the body to the path `scripts/scratch-file.sh new plan-body` prints, then `gh api repos/jfolcini/agaric/issues -f title='<title>' -F body=@<path> -f 'labels[]=plan' -f 'labels[]=impact:<level>' -f 'labels[]=cost:<level>' -f 'labels[]=risk:<level>'`, plus `enhancement` and the area labels. Done when the issue exists with its labels and every slice carries a lane.
6. **Hand off.** One slice goes to `/ship-issue #<plan>`; several go to `/batch-issues`. Say which, and stop. Done when the user has the issue link and the command.
