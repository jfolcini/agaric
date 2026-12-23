# Session 5122 — Keys typed as an overlay opens, and tests that raced

Follow-ups of an analysis of a week's CI failures. The red on `main` that started the session, a code block that lost its text, was fixed by #7736.

**Letters typed right after a shortcut were lost just after a start.** *New page*, the shortcut list, *Quick capture* and find-in-page loaded their code once the app was idle, and until it had run there was no field to take the keys. They are plain imports of `App.tsx` now. Together they are small, and nearly all they import was in the boot path already: the entry chunk grows by about a twentieth, within its budget, and the time to the first sidebar button at a fourfold CPU slowdown stays inside its noise.

The palette (Ctrl+K) and the search sheet that shows it keep the same window. Making them plain imports puts `ui/command` on the boot path, which `BlockTree.lazy-editor-import-graph.test.ts` forbids (#5441), and takes the entry chunk over its budget.

`e2e/typing-as-an-overlay-opens.spec.ts` holds each overlay's file back for a second and a half. Before the change each of the four fields ended empty. It replaces three tests that each waited for the file in their own way, and `search-sheet-mobile.spec.ts` loses the test that held back the find toolbar's file, which no longer exists on its own.

**`just check-fe` and the pre-push run the hand-stub ratchet when a test file changed.** The ratchet reads test files through `fs`, so vitest's graph never picked it. It now strips comments only from files that name the mock, and once.

**Three specs raced; the first two were reproduced by stretching the gap, the third by load.**

- `menus-popovers.spec.ts`, "an outside click closes the JournalCalendarDropdown": Radix listens for outside presses from a zero-delay timer it sets as the calendar opens, and the click could come first. With such timers delayed: 5 of 8 failed before, 0 of 8 after.
- `reload-keeps-editor.spec.ts`: four tests need typed text to be still unsaved when a peer's edit or a reload arrives, and a stall longer than the debounce broke that. They hold the page's timers for those steps. With a stall of 2.3 seconds put in: 12 of 12 failed before, 0 of 12 after. "the selection and the editor's own undo history survive a reload" was left alone: 54 runs with the event swept across the commit stayed green. So was the draft test, which the stall does not affect.
- `windows-close.spec.ts`, "with Animations off a window is gone at once", failed once in this PR's own CI run. The setting leaves an exit of 0.01 ms, and the window goes when the browser reports its end, which can take more than the three frames the test counted: 3 of 40 failed at a load of 19. The test now holds the exit and reads its length, for the setting and for the system's reduced motion: 80 of 80 passed under that load, and an exit of 200 ms fails it.

`index.css` said that these exits lose their animation name; its selector never matched them. Making it match was tried and dropped: the Select that turns Animations off loses its exit midway, Radix never hears it end, and the page stays hidden behind it. The comment says so now, and the selector that matched nothing is gone.
