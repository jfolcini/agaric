# Session 5096 — Windows close with the animation they have

#7606, first of its four parts. The palette, the shortcut list, *New page*, *New meeting*, *Report a bug* and the phone's search sheet were `{open && <Overlay open />}`, so closing one unmounted it before Radix could play its exit. `LazyOverlay` mounts an overlay on its first opening and keeps it from then on; each opening is a new instance, so it starts empty even while the last one is still leaving.

**Decisions.**

- Radix gives the focus back only once the exit has ended, so keys pressed meanwhile went into the closing window. `useFocusOnClose` gives it back as the close starts, unless the close moved the focus itself. It replaces `onCloseAutoFocus` in the palette, the shortcut list and *New page*.
- `close()` of the palette's store no longer clears what the palette shows; `open$()` does. Two readers of the closed store needed care: *Repeat last command* must not take an old `newTab`, and the search sheet clears the text when its other segment takes the palette's place.
- The palette the search sheet opens is marked `inSheet`. The sheet closes a moment before the palette's store does, and without the mark the desktop palette showed for that moment.
- A closing window is still in the page, so it must take no input: a double click on a palette row ran its command twice. `DIALOG_CONTENT_BASE` takes no clicks once closed, as `ui/sheet.tsx` had it, and `LazyOverlay` drops the focus that a window left without a place to give it back. The independent review found this one.
- *Quick capture* was already kept mounted, because it holds unsaved text.

**Not changed.** The windows a `BlockTree` opens (`BlockTreeDialogs`: `/meeting`, the query builder, the emoji picker, *Move to page*, a block's history) still go in one frame; #7606 does not list them.

**Tests.** `e2e/windows-close.spec.ts` holds each exit at its first frame and ends it by hand, so it does not race a fifth of a second.

Ran: every spec that opens one of these windows (none waited wrongly for a window that is now still closing), the vitest suites of the folders touched, and Stryker over `MeetingDialog`: what survives there is on lines this did not change.
