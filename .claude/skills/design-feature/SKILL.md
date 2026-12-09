---
name: design-feature
description: Turns a maintainer's feature idea into a `plan` issue that ship-issue or batch-issues can execute — restates the idea, looks the facts up in the code, interviews the maintainer in rounds, checks the design against Agaric's architecture rules, and files the issue as slices that each ship as one PR with the test lane that can show its failure. Use when the user types /design-feature with an idea. It files an issue, so it starts only on that request.
disable-model-invocation: true
argument-hint: <idea>
---

# Design a feature

The idea is `$ARGUMENTS`. The output is one `plan` issue; nothing is built here. #7214 (canvas pages) is the model: read its body before step 5. Its builders will read the plan as [agaric-pr](../agaric-pr/SKILL.md) § Premise check does, so every claim in it is one they re-derive against the code. Work the steps in order, and finish each on its done condition before starting the next.

1. **Restate.** One paragraph: what changes, for which user, in what situation today. Done when the paragraph names that user and the maintainer has confirmed or corrected it (it can be the first question of step 3's first round).
2. **Look the facts up.** Send subagents (Explore for read-only sweeps; in a cloud session, subsessions with `create_session` for a wide one) to find, each fact citing a symbol:
   - what the idea touches: components, hooks, stores, properties, commands, MCP tools, and the tests and e2e specs over them;
   - every reader and writer of anything the design changes, and how the generated bindings carry each new type;
   - the precedent for each interaction the app already solves elsewhere, to reuse rather than rebuild;
   - the user-visible words the design introduces, checked against the locale strings for a clash;
   - issues and PRs on the same idea (`gh api -X GET search/issues -f q='repo:jfolcini/agaric <terms>'`).

   Where a choice turns on a measurement (a library against our own code, a frame rate), build a throwaway spike on a branch and cite its branch and commit; it never merges. Done when every question the code can answer has a cited answer, and what remains is the maintainer's to choose.
3. **Interview in rounds.** A round is a few related questions in one AskUserQuestion call, within the limits its schema states. Each question puts the recommended answer first, labelled `(Recommended)`, with its trade-off in the option's description, and offers only options the facts support. Build the next round on the answers. Without the tool, ask the round as a numbered list in one message and end the turn. Before the last round, walk each flow by mouse, keyboard only, touch and screen reader, and ask about every gap the walk finds. Record each answer as a dated, numbered decision. Done when every open question is one only building can answer.
4. **Check the architecture.** Hold the design against `AGENTS.md` § Key Architectural Invariants and § Architectural Stability. A new table, column, migration, op type, Zustand store, materializer queue, sync message or dependency, and any change to `AGENTS.md`, is its own question to the maintainer, with the property-based design (or the existing mechanism) as the recommended answer. Then have a subagent that did not write the design check each load-bearing claim against `origin/main` at a named commit; mark what it confirmed *verified*, and fix or drop the rest. Done when the design adds none of those or names the decision that approved each, and every claim a slice rests on is verified.
5. **Write the plan issue.** Mirror #7214's sections: maintainer decisions; scope (v1, after v1 ranked by value, deliberately not in v1); UX; data model; backend; frontend; testing rules; slices; risks. Cite limits by their constant's name. Each slice:
   - ships as one PR that says `Refs #<plan> (slice <id>)`, ticks its box with `Merged in #<n>`, and records in the body any way it departs from the plan; the last slice's PR says `Closes #<plan>`;
   - has an id, a title, a `batch-issues` model row (rote, easy, typical, toughest) and the slices it depends on;
   - leaves `main` releasable on its own: a feature that takes several slices stays behind a gate that only its launch slice exposes;
   - holds every rule from the other sections that it implements, written in its own bullets, and the code it adds together with that code's first caller;
   - names the lane that can show its failure (`AGENTS.md` § Testing invariants rule 5) with its e2e scenario in one line, and the falsification target for each rule it implements;
   - names what only a device or the maintainer can confirm, as its merge condition.

   Close the slice list with the parallel tracks. Questions only building can answer go under *Left to building*, so the plan reads as ready. Then check that every rule of the other sections sits in a slice bullet, and that no slice breaks a rule of the plan (a pointer action shipped before its keyboard twin). Write the body to the path `scripts/scratch-file.sh new plan-body` prints, and file it: `gh api repos/jfolcini/agaric/issues -f title='<title>' -F body=@<path> -f 'labels[]=plan' -f 'labels[]=enhancement' -f 'labels[]=impact:<level>' -f 'labels[]=cost:<level>' -f 'labels[]=risk:<level>'`, plus the area labels. Done when the issue exists with its labels, and every rule maps to a slice and every slice to a lane.
6. **Hand off.** One slice goes to `/ship-issue #<plan>`; several go to `/batch-issues`. Say which, and stop. Done when the user has the issue link and the command.
