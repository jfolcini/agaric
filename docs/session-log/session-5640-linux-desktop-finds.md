# Session 5640 — five faults found by hand on a Linux desktop

Asked: five faults seen on GNOME 46 under Wayland with the packaged app, fixed for 1.2.0. A sixth, found by the review, is fixed here too.

## What changed for a user

- **The window keeps its size.** Under Wayland it came back 52 px wider and 89 px taller at every start.
- **A dark start is dark from the first frame.** The window was the desktop theme's light grey for some 80 ms.
- **The last row of a wide table takes the mouse.** The table's scrollbar has its own room under the table, as a diagram's does. A table that fits has no bar and looks as it did.
- **Blocks → Page keeps the line at the top** when a picture above it is still loading.
- **A tooltip closes when the mouse leaves the window** from the control it belongs to.
- **Quitting right after a start ends the app.** It could stay in memory without a window, and the next start then handed over to it and showed nothing.

## How

- `keep_size` keeps `gtk_window().size()` on Linux, the size `gtk_window_resize` takes. tao's `inner_size` counts the title bar and the shadow under Wayland.
- That alone left two faults, seen under a headless GNOME Shell: the window-state plugin still keeps tao's size, so each start opened too large and jumped back once the page was up; and a window that was maximized, restarted and restored had the plugin's size and still grew. So on Linux the kept size is set as the web view is made, before the first frame. GTK counts in logical pixels, which is why it need not wait for the page as on Windows and macOS. It is held to the screen's room only once the page is up, as before: until the window is placed, the screen it asks about can be another one.
- The plugin keeps its own `SIZE` flag. Without a width and height it does not restore the position under X11.
- GTK shows the window before WebKit draws, so the window has the kept colour too. On Linux alone: the light frame was seen there, and a macOS title bar can take a tint from the window's colour.
- The table uses the `::-webkit-scrollbar` rules every `ScrollArea` has (`controls.css`).
- `PageModeEditor` holds the place (`holdScroll`) instead of setting it once. `holdScroll` takes the mode whose rows it looks for, because block mode's tree is still on screen as page mode opens. A wheel, a press or a key ends the hold.
- The tooltip: Radix closes on the next `pointermove` after the pointer has left the trigger, and outside the window there is none. The shared `Tooltip` listens for `mouseleave` on the document's root while it is open.
- Quit: a page still starting has `listen` calls that hold every worker until the main thread runs their script, and at quit the main thread waited for the compaction check, which needs a worker. It now waits 5 s at most. A check cut short costs no more than a kill does: a snapshot pass is one transaction, and the next boot repeats the index work of a cursor left behind. `durability_cost` puts a snapshot pass of 10K blocks under 0.2 s in a debug build. Tauri's `tracing` feature is what makes `listen` wait; the IPC traces need it, so it stays.

## Traps

- WebKitGTK gives a block that opens or closes its height before the table has its bar, and does not lay the block out again. The block was 10 px short. A 1 ms animation of the box's padding (`table-bar-room`) has it laid out once more.
- `browser.click()` on the Blocks | Page switch scrolls the page up to it first, so a test of the place at the top presses `Ctrl+E`.
- `tr:last-child` finds the header row of the static table, which stands alone in its `thead`.
- GNOME Shell runs in a container with `--headless --no-x11`, and with `DBUS_SYSTEM_BUS_ADDRESS` set to the session bus. Without a system bus its start fails.

## Not covered by a lane

The size under Wayland and the colour of the first frame: every lane runs under X11, where `inner_size` and GTK's size are the same, and WebDriver sees no frame before the page. `window_start.rs` says so. The hang at quit depends on the load of the machine: a unit test holds the limit, and the call in `run` was checked by hand.

## Shown red

- `npx vitest run src/components/ui/__tests__/tooltip.test.tsx src/editor/page-mode/__tests__/page-mode-switch.test.ts`: without the `mouseleave` listener "closes" finds the tooltip still there; with `holdScroll` ignoring its mode or its null offset, the two "holdScroll on the way to page mode" tests are red.
- On the binary of `main` (`just e2e-real`): in `smoke.e2e.ts` "the click on the last row did not open the block", then, with that part passed, "the click did not reach the last row’s third cell", and "the tooltip stayed with the pointer outside the window"; in `page-mode-reveal.e2e.ts` Line 7 at the top where Line 17 was. Without `table-bar-room` the scrollbar of the open table lay over the next block, and with it on the open table alone: "the scrollbar of .markdown-table lies over the next block".
- By hand under GNOME Shell 46, Wayland, WebKitGTK 2.52.6: `main` went 1024 × 768, 1076 × 857, 1128 × 946 over three starts, and the frame was (246,245,244) for 84 ms before the kept colour. With the fix the size was the same over eight starts, two of them maximized and two restored, each from its first frame; and the kept colour was the first one drawn.
- The hang at quit, by hand on a loaded machine with the window closed 2 to 3 s after a start: `main` stayed for good, its main thread in `compact_when_due` and its workers in `listen_js`. With the fix the same runs ended after 5 s with "compaction check on exit did not end" in the log. With `recv` in place of `recv_timeout`, `block_on_at_most_tests` never ends.

## Review

An independent reviewer read the branch and ran its reds again. Two findings, both fixed here: the closed table lacked `table-bar-room`, so the next block moved 10 px when a wide table was opened and left; and the hang at quit. A second look at the two fixes found nothing.

## Ran

`just check-fe`; the specs `smoke`, `page-mode-reveal` and `keep-running` of `e2e-tauri/` on the built binary; the table, diagram and page mode specs of `e2e/`; the `window_start`, `tray` and `block_on_at_most` tests of `agaric`; clippy. The full lanes are CI's.
