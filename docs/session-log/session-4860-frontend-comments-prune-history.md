# Session 4860 — frontend comment-rot sweep, source (#7457)

Comment-only pass over the frontend source outside the editor and block-tree components (already swept): `src/stores`, `src/hooks`, `src/lib` (including the Tauri mock), `src/editor`, the remaining `src/components` and the top-level `src/*.ts`. Tests are the next slice.

What went in: an automated pass strips review labels, issue-number parentheticals and "#N —" lead-ins from comment lines; a hand pass rewrites the narrative history in the heaviest files (the markdown serializer and parser, the in-page find matcher, the mock's history, pages, seed, revert, sync and cohort handlers, the backlink hooks and panels, `export-graph.ts`, `app-error.ts`, `preferences.ts`, `block-title.ts`) into present tense or conditionals. The in-page find fold's benchmark tables went with the harness they cite, which no longer exists.

Not done here: roughly seven hundred weaker narrative hits ("used to", "#N" pointers) across the long tail of files; they read correctly and are left for a later pass.

Traps: a label strip can leave a sentence-start capital on an identifier or a mid-sentence capital; both were scanned for and fixed. String literals (error messages, i18n values) are code and were left alone. Each changed file was checked to transpile identically with comments removed, and `oxfmt --check` ran clean.
