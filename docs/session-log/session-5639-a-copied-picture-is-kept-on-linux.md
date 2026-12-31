# Session 5639: A copied picture is kept on Linux

On Linux a picture pasted as picture data (a screenshot, a web browser's *Copy image*) was shown until the restart and lost after it: `![](blob:tauri://localhost/…)` was saved in the block and nothing was attached. With no line being written, and from the menu, it said "Failed to paste blocks", as it did on an empty clipboard.

**Cause.** WebKitGTK gives the page a paste event with nothing in it. ProseMirror then lets the webview paste into a hidden element and takes what lands there, an `<img>` with an address of the page's own that dies with it. The reads that no event brings ask only for text.

**What changed.**

- `read_outside_files`, the command that already reads the files WebKitGTK keeps from the page, answers with the copied picture when no files are copied. `gtk-clipboard.ts` asks it on an empty paste too, and sends the event again with the file, so the editors attach it as in every other webview. No capability, setting, table or format is new.
- `readClipboard` (the menu, Ctrl+V with no line being written) asks the same command, and an empty clipboard is no failure.
- Page mode's menu dropped the files `readClipboard` gave it, on every system; it now pastes them.
- The image node takes no `blob:` address, so no paste can save one again.

**Traps.**

- In the real app, `navigator.clipboard.write` is no stand-in for another program: WebKit lets the page read back what the page wrote, so the at-rest tests passed on the app without the fix. The specs copy with `xclip`, now installed in the lane.
- `xclip` answers every request with what it holds, whatever kind was asked for: a JPEG came back for `image/png`, and copied text would have been a picture. The answer's own type is checked.
- Ctrl+V with no line being written fires a paste event too. The keydown's own read, which stands in for an event that does not come, must not run while the backend is still reading a large picture, or it is pasted twice (`isReadingPaste`).
- A paste pressed while blocks are still being copied is `copy-in-flight.ts`'s to hold. The first version read the clipboard for it, so a fast Ctrl+C, Ctrl+V with an old screenshot on the clipboard pasted the screenshot or nothing. The review found it.
- Opening the menu dismisses the toasts, so a test that looks for a toast at the end sees none; the spec records them as they come.

**Left as it is.** Text beside a picture, with no HTML, pastes as text: the event does not say that there is a picture, and every paste of words would have to ask. Quick capture and *Edit as Markdown* take text only, on every system.

**Red first**, on `main`'s app with the new specs (`e2e-tauri/block-clipboard.e2e.ts`): both picture tests fail with `the page's blocks never had 1 file(s)`, the empty-clipboard one with `Failed to paste blocks`. Each guard was then taken out alone with `just falsify` and turned its unit test red.

**Run:** the whole `block-clipboard.e2e.ts` on the fixed app; vitest for the clipboard, the block tree, the editor and page mode; nextest for `gtk_clipboard` and the bindings; clippy. By hand in the real app, with `xclip`: a JPEG, a dead `blob:` address as HTML, Ctrl+Shift+V, *Edit as Markdown*, a canvas card and page mode's menu.

**Review.** Three findings. The paste during a copy: fixed, with its test shown red first. A test's header that still named `blob:`, and a comment in `ImageNodeView.tsx` that no longer did though an old block's address still loads: fixed. `xclip` missing from the package list in `e2e-tauri/AGENTS.md`: left for the maintainer; `scripts/e2e-tauri-local.sh` names it when it is missing.
