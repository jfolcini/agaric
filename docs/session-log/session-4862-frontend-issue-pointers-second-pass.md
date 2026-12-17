# Session 4862 — second pass on issue-number pointers in frontend comments (#7457)

Comment-only pass over frontend source, tests, `e2e/` and `e2e-tauri/`. The first pass left issue numbers in shapes its patterns missed; this one removes them.

What went in: qualified lead-in labels ("#N item 1 —", "#N review 3 —", "#N D2 —", "Issue #N —"), parentheticals that hold only issue numbers with a qualifier ("(#N decision 8)", "(#N-R4)"), and an issue number standing as an adjective after an article ("the #N broken-image fallback" now reads "the broken-image fallback"). Directive lines and guard markers were skipped, so no disable or allow comment changed. String literals, test titles included, were left alone.

Not done here: narrative history in prose ("used to", "no longer", "before #N") and pointers woven into a sentence need a hand pass, which follows in its own PR.

Each changed file was checked to transpile identically with comments removed; `oxfmt --check` and `typos` ran clean.
