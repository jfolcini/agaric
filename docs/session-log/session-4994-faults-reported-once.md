# Session 4994 — thirteen faults reported once

Issue #7584 lists thirteen small faults that one reviewer each had seen. Each was first shown failing, then fixed, then shown gone. Two were gone already with #7628 and needed no code: a code block that moved when clicked (`e2e/focus-moves-no-text.spec.ts` pins it), and the properties drawer that missed a tag typed a moment ago (`e2e/typed-tag-suggestions.spec.ts` passes on the real backend).

## Decisions

- **`Ctrl+T`** (maintainer, 2026-12-22): it opens the palette's page search, and the page picked or created there opens in a new tab, in an empty space too. *Open in new tab* in the page's ⋮ menu still copies the current page.
- **A block reference's title** is stored without its Markdown marks, but with its references as ids between two private-use characters: at that moment the target may not be loaded, and it can be renamed later. Whoever reads the title fills the names in (`shownTitle`), one level deep, so two blocks that reference each other end. A page link is marked with a `/`, since it shows the last part of its page's title where a tag or block shows all of it. The ids are not kept as `[[ULID]]`, because a page's own title may hold one, a tab takes that title from the same store, and the title's editor writes it back: naming it there would have turned the link into text.
- **The sidebar's smallest width** is the one at which every view's name fits in all five languages; German's *Synchronisieren* sets it. A narrower width kept from before falls back to the default.
- **Dropping on Windows**: Tauri documents that `dragDropEnabled: false` is needed for HTML5 drops there, and nothing listens to its handler. With the handler off the webview treats a drop nobody takes as a request to open the file or link, in place of the app, so `main.tsx` refuses such a drag, except a link over a text field. Windows itself is unchecked. By the source of the pinned `tauri`, page drops were dead on macOS too, and drops of files and links on Linux; both are worth a look in the installed app.
- **Page mode** never scrolled the edited line back above the phone's keyboard when it opened, which block mode does; the chips could not be kept in sight without that.

- **Escape from the palette** opens the block that was being edited again, with its caret: `Ctrl+T` used to leave the block open, and the letters typed after an Escape were lost. It holds for `Ctrl+O` as well.

## Traps

- Under a long-mounted component the React Compiler caches `getShortcutKeys('createNewPage')` for good, so a rebound key showed only after a restart; the tooltip's own component mounts with each tooltip.
- A drag of the sidebar past the icon rail's width folds it, so a test for the smallest width must stop before that.
- A file dropped by `Input.dispatchDragEvent` opens in a new tab a moment later; the test asks for a tab of its own afterwards and compares the list.

## Shown failing

The new browser tests were run against the merge base with the old code, in a second worktree, and against this branch: all failed there at the assertion each fault predicts and pass here. The unit tests were falsified one line at a time with `just falsify`.
