# Session 4613 — a transcript at the end of a long page opens in place

**The bug.** On a minutas page (the summary as blocks, the recording block after them), opening the transcript jumped the page to its top and the transcript never showed (reported on the 1.0 AppImage). Reproduced in WebKitGTK's MiniBrowser over WebKitWebDriver against the mock bundle, at 1.0.0 and on main, and then in Chromium too. It is not WebKit's: it shows wherever the recording is not at the top of the page. The specs had the recording as a page's only block, already at the top.

**Cause.** `TranscriptRows` windows its rows against the page's scroller. On attaching to a scroll element, `@tanstack/virtual-core` scrolls it to its offset, and before the first scroll event that offset is `initialOffset`, 0 by default. The page jumped to the top, the recording's row left the viewport and became a placeholder, and the transcript unmounted along with its open state. The fix passes the scroller's own `scrollTop` as `initialOffset`, so attaching writes the position the page already has. The other virtualizers attach to their own containers, which start at 0.

**Test.** `meeting-attachments.spec.ts` (bridge) gets a page of 40 blocks with the recording last; opening the transcript must render its first line and keep the toggle on screen. Without the `initialOffset` line the spec is red at the first line ("element(s) not found"); with it, it passed three runs. In WebKitGTK with the fix the page records no scroll at all, and 23 rows render.

**Review notes from #7223**, which merged after session 4606's sweep: `AttachmentAudio`'s rate state takes the rates' own type, so `as never` goes and `next` falls back with `?? 1`; `useAttachmentText` guards on `enabled`, since `wanted` only differed from it once the text was read, when the effect returns early anyway.

Ran: `npm run typecheck`, the attachment vitest suites, `attachments.spec.ts` and `meeting-attachments.spec.ts` on the bridge against the production preview.
