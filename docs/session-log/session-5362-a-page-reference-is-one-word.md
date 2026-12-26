# Session 5362 — A page reference is one word

The full mutation run on `cf7697f` left 20 frontend findings open in `tokenize.ts` (#3764): the tokenizer keeps `prop:author=[[Two Words]]` in one word since #7892, and only the tests of other modules said so.

- One table of cases in `tokenize.test.ts`: a closed `[[` right after `:` or `=` holds its spaces; one anywhere else, a single `[`, or one that never closes does not. Each case fails on at least one mutant or names a branch: `node scripts/run-mutation.mjs tokenize` reports no survivor.
- Two expressions had mutants that change nothing (`?? ''` for the type checker, `i + 2` where `]]` cannot start earlier). They are written without them, with the same result.
