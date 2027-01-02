# Session 5713 — a closed modal gives the focus back once

An empty block left just as the quick switcher finished fading out opened again (#8379). `useReturnFocus` gave the focus back as the modal closed and again as its exit ended, and the second time reopened the block the user had left meanwhile.

`rememberFocus` now gives the focus back once: after a `giveBack` that worked, the next ones answer true and do nothing. The rule sits there and not in `useReturnFocus`, because a modal opened from another one goes through the first one's `giveBack` as well. `true` also keeps Radix from sending the focus to its own trigger. An attempt that failed is still repeated at the end of the exit, and a caller with its own `onCloseAutoFocus` still gets its only one there.

Trap: with that alone, a nested modal's late `giveBack` would start keeping what is typed for an editor that never takes the focus, and the keys would be gone for up to five seconds. `keepTyped` therefore does nothing once the focus was given back.

`e2e/palette-link-insert.spec.ts` no longer waits for the palette to be gone (the wait came with #8377).

## Tests

- `e2e/closing-gives-the-caret-back.spec.ts`, `a new line left empty as the palette has faded out is not kept`: the spec lengthens the fade and ends it in a capture listener for the Escape that leaves the line. `PW_PORT=5561 just e2e-bridge e2e/closing-gives-the-caret-back.spec.ts -g "left empty as the palette"` failed 3 of 3 on the old code, the backend holding `['roses', '']` instead of `['roses']`.
- `src/hooks/__tests__/useReturnFocus.test.tsx`, `gives it back once, …`: red when either half of the fix is taken out (`just falsify`), the focus going back to the editor or the key being swallowed.
- With the fix both the new spec and the one without its wait passed 15 of 15 on the real backend.
