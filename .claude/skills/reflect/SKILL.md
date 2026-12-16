---
name: reflect
description: Learns from the session logs — archives the closed hundreds, digests the friction in a range of sessions, turns each recurring lesson into the strongest fix that holds (an existing tool's rule, a recipe, a guard, a test, then prose in AGENTS.md or a skill), trims prose a check now enforces, and opens one PR for the maintainer to approve. Use when the user types /reflect, or asks to mine the session logs, learn from past sessions, or update AGENTS.md and the skills from them.
disable-model-invocation: true
argument-hint: "[new | all | latest | N | A-B]"
---

# Reflect

The range is `$ARGUMENTS`, or `new`: every session after the last reflection. The scripts do the mechanical work; you do the judgment. Every candidate is a hypothesis until the code and the cited sessions back it, as in [agaric-pr](../agaric-pr/SKILL.md) § Premise check. Work the steps in order, and finish each on its done condition before starting the next.

1. **Branch and archive.** Branch from a fresh `origin/main` (agaric-pr § Commit and push). Run `just session-archive --dry-run`; if it would fold anything, run `just session-archive`, read the diff, and commit it alone with the command it prints. Done when only the newest hundred is left as individual files, and any archive commit is made.
2. **Digest.** `f=$(scripts/scratch-file.sh new digest); just session-digest <range> > "$f"`, then read the whole of `$f`. It reads the archives and the newest, partial hundred alike. Its table counts, per theme, the sessions with a friction sentence in each of the last five hundreds: a theme still present in the newest hundred is live, one that stopped is likely fixed. For a range wider than five hundreds, also digest each hundred alone, newest first (`just session-digest 4601-4700`), and stop once older hundreds add no candidate. Those describe code and process that have since changed. A whole-history pass may hand each block of hundreds to a read-only Explore subagent that returns candidates in step 3's shape. Done when every theme with sessions in the newest two hundreds has been read, and each lesson section the digest lists has been read.
3. **Candidates.** A candidate is a lesson that would change what a future agent does: a trap, a wasted run, a wrong premise, a correction. It needs two sessions, or one correction from the maintainer. For each one, read the sessions it cites in full (`grep -n '^## Session N ' docs/session-log/sessions-*.md`, or the session's own file). Write it down as the claim, the sessions, and the failure it caused. Done when each candidate has those three, and every candidate whose sessions disagree with it has been dropped.
4. **Check it against today.** Grep the code, `AGENTS.md` and the nested `AGENTS.md` files, `.claude/skills/`, `prek.toml`, `justfile` and `scripts/` for each candidate. Drop it when the code no longer allows the mistake. A candidate that prose already covers but that still recurs means the prose is not working, and is a reason to enforce it in step 5. Done when each candidate is marked live, covered-but-recurring, or gone, with the grep that shows it.
5. **Fix each live candidate at the highest rung that holds.** Name the rung and why a higher one would not hold:
   1. Remove the path that allows the mistake: one owner, one supported way, the old way deleted.
   2. A rule an installed tool already has. `just lint-catalog <word>` lists the oxlint and clippy rules on offer but not turned on. Also check the compiler settings (`tsconfig`, `rustc` lints) and the config of `sqruff`, `typos`, `taplo`, `zizmor`, `shellcheck`, and `knip`. Turning one on means burning its hits down to zero in the same PR (`AGENTS.md` § How we work).
   3. A mechanical step agents repeat by hand becomes a script with a `just` recipe in the group it belongs to.
   4. A guard of our own, only under `AGENTS.md` § Guards earn their keep. The cited sessions are its defect. Its failure message names the fix, and is then the documentation.
   5. A test that goes red on the mistake.
   6. Prose, last, for judgment calls only: in the skill that runs the step, or in the nested `AGENTS.md` where the mistake is made. Use the root `AGENTS.md` only for a principle that holds repo-wide. Write one sentence with its reason (§ How we work, *Say it once*).

   Show each new check red on the real past mistake (`AGENTS.md` § Acceptance is falsification). Done when every live candidate has a change in the diff, or a recorded reason it gets none.
6. **Trim.** Read the `AGENTS.md` files and the skills for prose that a check now enforces, that describes a trap the digest shows has stopped, that repeats another file, or that never changed what an agent did. Delete it, or move it to the check's failure message. There is no quota in either direction: a rule stays as long as it still earns its place. Done when each deletion names its reason.
7. **Ship for approval.** Make one PR with one commit per rung (archive, tool rules, recipes and guards, prose), under agaric-pr § Commit and push and § Open the PR. Its session log carries this line on a line of its own, which is where the next `new` range starts:

   ```text
   Reflected: sessions <first>–<last>
   ```

   The body lists each change with its sessions and its rung, then the dropped candidates with one reason each. Edits to `AGENTS.md` need the maintainer's approval, so the PR waits for it. Merge under agaric-pr § Merge only after the maintainer approves. Done when the PR is open and the maintainer has the link.
