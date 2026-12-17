# Session 4856 — frontend editor comment-rot sweep (#7457)

Comment-only pass over `src/components/editor/` (including `BlockPropertyEditor`) and `src/components/block-tree/`, the editor files session 4853 did not reach. No code changed.

What went in: comments say why in the present tense. Review-round labels ("#976 (item 10)", "Finding 33", "Fix 6", "#4041 review note 5"), dated user-feedback notes, "used to / no longer / previously" narration and issue-number justifications are gone; concepts named only by an issue number carry a descriptive name (the ownership gate, the reuse gate). `BlockPropertyEditor`'s inline-edit comments keep their reasoning — never write against a guessed type, why an emptied chip deletes, why the definition is carried on rename — without the issue trail.

Left alone: `oxlint-disable` reason comments and their `see #4406` pointers, and bare issue numbers that a WHY still needs.

Verification: each changed file transpiles to identical JavaScript with comments removed, before and after; the diff was checked to touch only comment and blank lines. No tests ran, since no code changed.
