# Session 5564 — times typed on Linux, Quit in the window, and a window that opens dark and at its size (#8058)

The fifth pull request of #8058: what differs on a Linux desktop.

## Built

- **R1-07, R2-02**: a time is a text field of our own on a computer (`TimeInput`), in the reminder, in a property with date and time, and where values are converted. It reads `830`, `0830`, `9:15`, `9.15`, `17h45`, `9:15p` and `21:15`, on Enter or on leaving, once. WebKit's own field starts the hour anew at the third figure, and the reminder saved each step. A phone keeps the system's field with its wheel or clock.
- **R1-17**: *Quit Agaric* in the palette on a computer, and `Ctrl+Q` on Linux. Both take the tray's way out, which waits for the saves.
- **R1-11, R1-13**: `window-start.json` beside the vault keeps the theme's background and the window's size in the page's own pixels. The web view is painted in that colour before the page exists, and a window that comes back on a screen of another scale has the size it was left at.
- The end of the app leaves a field that is being typed in first, so a time or a property that saves on leaving is saved, and waits for the reminder's save too.

## Decided

- **`Ctrl+Q` on Linux alone.** `⌘Q` is macOS's own, and Windows closes with `Alt+F4`. A key can be set on both.
- **The size is kept, not a least size of 900 × 600** as the issue proposed: a window made narrow on purpose would have been widened at every start.
- **Quit is not among the recent commands**: it would lead them at the next start, where `Enter` or a digit runs the first.
- **What a time field cannot read** puts the last value back. A list of what was meant would be more than the slip is worth.

## Left

- **R1-16**, `F11` for full screen: `F11` is focus mode on purpose.
- **R2-10**, a lane that runs the browser tests on WebKit: a job of its own for every pull request, for faults that a single `it` on the real binary shows as well.

## Traps

- On Linux tao reports no change of scale, so a scale kept beside the window-state plugin's physical size goes stale while the app runs, and the next start halves or doubles a window that was right. A review found it; the size itself in logical pixels needs no scale.
- What the plugin has restored is already held to the window's least height, so it cannot be scaled back.
- *Quit* destroys the window without closing it, so nothing hears of a close: what the next start needs has to be kept before the window hides (`tray::quit`).
- The driver kills the app at the end of its session. A test of what is kept at a close has to close the window itself.
