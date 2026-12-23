# Session 5037 — the repeating-task spec reads near dates in words

`main` went red in `e2e/task-repeat-lines.spec.ts` on the bridge: two PRs that share no file met there. #7657 added the spec, which looks for "Dec 25" in the Agenda list; #7671 made a date chip say the weekday for the next days. The spec now reads the day a chip stands for from its `time` element, not its words. The lines are those of #7665, taken as they are so that both merge without a conflict.

Run on the bridge build of `main`'s red run: without the fix the same failure as in CI, "Expected /Dec 25/, Received …Friday…"; with it, green.
