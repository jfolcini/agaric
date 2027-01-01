# Session 5689 — A PDF opens in an older WebView

Issue #8334: the emulator's WebView 133 opened no PDF, because pdf.js 6.5 calls `Map.prototype.getOrInsertComputed`.
The reader, its viewer and the vendored worker now come from pdf.js's legacy build, which brings every such function along.

The smaller-looking fix, adding the one missing function, would only have moved the error.
WebView 133 also lacks `Uint8Array.prototype.toHex`, which the worker calls for every document, `RegExp.escape`, which the search calls, and `Math.sumPrecise`; 125 also lacks `Promise.try` and `URL.parse`.
A file of our own would have to name each of them, on the page and in the worker, and again at each pdf.js bump.

Found by running the built app in real older browsers, downloaded from Chrome for Testing and Playwright's CDN, with six PDFs:

- Chrome 125, 133 and 144 open all six. Chrome 119 lists the pages but shows none: pdf.js sizes them with CSS `round()`, which came with 125.
- WebKit as of Safari 18.4 opened none before and opens them now. macOS 13 stops at Safari 18, so no PDF opened on the oldest macOS the app supports.
- WebKitGTK 2.50.4, the one in the released AppImage, has every function pdf.js calls.

Traps: two `vite preview` of one project need `--bypass-lock`, and a pinch through CDP has no `screenX` in Chrome 125 and 133, so `two fingers size the page` fails there without a fault in the app.

The red, before the change: `npx playwright test e2e/pdfjs-v6-smoke.spec.ts -g older`, no page indicator within 15 s.
With any one of the three parts taken from the other build again it is red: the page (`Promise.try`), the viewer (`RegExp.escape`), the worker (no page indicator).
