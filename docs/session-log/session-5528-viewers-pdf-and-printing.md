# Session 5528 — the picture viewer, the PDF reader and the printed page

First of three pull requests for #8047: what the full-screen viewers do, and what a printed page holds. Attachments in the page and pasting follow.

- **Prints.** What is folded, and what lies past *Show more*, now prints. Both are unmounted on screen, so `useIsPrinting` turns the fold and the mount cap off from the moment the print prepares (`PRINT_FILL` or `beforeprint`) to `afterprint`. The cap had to go with the fold: an unfolded page can push rows over it.
- **A cancelled print on Linux** sends no print event at all (seen in webkit2gtk-4.1), so *Print…* sends `afterprint` itself when `window.print()` returns with none heard. Without it folding stayed off for good.
- **Highlight after selecting.** pdf.js marks only a selection made with the tool on. Its `highlightSelection` action works once the mode has changed, so the reader sends it from `annotationeditormodechanged`; before that it only announces the editor's own menu, which this reader does not have.
- **The page a PDF was left at** and *Dark pages* are preferences of the device (`agaric:pdf:pages`, `agaric:pdf:darkPages`). The first keeps the 200 files read last.
- **Dark ink on a clear ground** is told from the picture's pixels, at 48 px, and only in the full-screen viewer. In the page such a picture stays as it is.
- *Open externally* in the picture viewer never opened anything: it passed a path inside the app's data to the browser. It is *Download* now, as in the PDF reader.

Not built: closing the picture viewer with a pull down (the X, `Escape` and a tap beside the picture do it).
