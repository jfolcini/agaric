# Session 5121 — code without a language keeps its text

A code block without a language went blank a moment after it was shown when its text looked like no language: `hello world`, a shopping list, an address. The stored text was safe and came back in the editor.

`highlightAuto` answers with an empty tree when no grammar scores, and the renderer drew that tree in place of the text. Such code now stays plain.

Found through `main`'s run on 312a8cc: `palette-link-insert.spec.ts` clicked level with the last line of a code block that had just lost its lines. On a faster machine the click came before the colours.

Shown red with `just falsify`, by taking the new condition out: `code.test.tsx`, and `block-line-break.spec.ts` on the real backend.
