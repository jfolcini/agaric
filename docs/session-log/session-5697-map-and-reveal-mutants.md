# Session 5697 — The browser tests' map after 1.2.0, and the mutants of the Android reveal code

What was left to do once 1.2.0 was tagged, in one PR.

**`e2e/coverage-map.json`** is the artifact of the `e2e-coverage-map` lane on `7d941bd1`. It holds 37 specs the old map did not, so a change to what they run picks them again. The lane was red twice over: for those 37, which is how it asks for this commit, and for one failed test, "in a narrow window Tab …" in `block-select-cursor.spec.ts`, whose cause #8344 had already fixed on `main`. The map keeps what a failed test ran. `caret-behind-chip`, spec and source, has the name #8348 gave it since.

**#8008, `markdown-reveal`:** the frontend lane on the same commit left 13 mutants in what #8336 had added for Android.

- Seven are caught now: the Backspace that puts the page's caret back (four tests, each on one of its conditions), a suggestion answered by a second extension in the same change, a word taken up and written as it was, and the comment that holds a drawn marker's place.
- Three went with the code. The default of `markerDom`'s `kind` had no caller, and the last letter before a closing marker is read from the document instead of from a node that the types say may be missing.
- Three sit in a condition that is there for the types, and are on the accepted list with the reason.

A first version of the two-extension test caught nothing: the second extension ran after `MarkdownReveal`, whose priority is 1001. It needs a higher one.

**Two `AGENTS.md` lines**, each with the maintainer's yes to its exact text: what `src/test-setup.ts` resets before a test, and that a workflow that tests a PR runs nothing on a draft.

Suites run: the vitest files of the extension and of `CaretBehindMarker` beside it (231 tests), each new test shown red with `just falsify` on the line it is for, and `node scripts/run-mutation.mjs markdown-reveal`, whose survivors are all on the accepted list. The rest is CI's.
