# Session 5689 — A PDF opens in the installed app

Issue #8334: the installed app opened no PDF, on any platform. Two causes, each enough alone, and a third fault behind them.

**The app's own security rule.**
The reader hands pdf.js a `blob:` URL, pdf.js requests it, and `connect-src` in `tauri.conf.json` did not allow `blob:`.
It does now: such a URL is the page's own memory, so nothing new can leave the app, and `img-src` and `media-src` allow it already.
Handing pdf.js the bytes was the other way; it copies a file of any size once more, because pdf.js takes the array away, and changes both callers.
No browser lane applies the rule, so every PDF spec passed; the test is in the real-binary lane.

**Older WebViews and macOS 13.**
pdf.js 6.5 calls `Map.prototype.getOrInsertComputed`, which WebView 133 (the emulator's) and Safari 18 (the last on macOS 13) lack.
The reader, its viewer and the vendored worker now come from pdf.js's legacy build, which brings every such function along.
Adding the one missing function would only have moved the error: WebView 133 also lacks `Uint8Array.prototype.toHex`, which the worker calls for every document, `RegExp.escape`, which the search calls, and `Math.sumPrecise`; 125 also lacks `Promise.try` and `URL.parse`.

**Scanned pages and some Asian text stayed blank.**
The review found this one, with the first two fixed.
pdf.js fetches its decoders for fax (CCITT), JBIG2 and JPEG 2000 pictures, and the encodings of Chinese, Japanese and Korean text whose font is not in the file, while it draws; the app shipped none of them and named no place for them.
The build now copies them from `pdfjs-dist` to `pdfjs/`, about 2 MB.
pdf.js has each decoder in WebAssembly and in plain JavaScript; the app takes the second, which is slower and needs no change to the security rule.
Its symbol fonts stay out: a tick from ZapfDingbats shows without them.

Checked with six PDFs: the real Linux app opens all of them, with no violation of the rule.
The built frontend opens them in Chrome 125, 133 and 144, from Chrome for Testing, and three of them in the WebKit of Safari 18.4, from Playwright's CDN.
Chrome 119 lists the pages but shows none: pdf.js sizes them with CSS `round()`, which came with 125.
On the Android emulator, WebView 133, the app opens an imported two-page PDF and finds a word in it.
WebKitGTK 2.50.4, the one in the released AppImage, has every function pdf.js calls.

Traps: two `vite preview` of one project need `--bypass-lock`, and a pinch through CDP has no `screenX` in Chrome 125 and 133, so `two fingers size the page` fails there without a fault in the app.

The reds, before the change:

- `just e2e-real e2e-tauri/editor-durability.e2e.ts`: "the reader shows: … This PDF cannot be shown here.", with the legacy build in and the rule as it was.
- `npx playwright test e2e/pdfjs-v6-smoke.spec.ts -g older`: no page indicator within 15 s. With one of the three parts taken from the other build again it is red: the page (`Promise.try`; both its imports, in `PdfViewerDialog.tsx` and `usePdfZoom.ts`, since either one brings the functions), the viewer (`RegExp.escape`), the worker (no page indicator).
- `npx playwright test e2e/pdfjs-v6-smoke.spec.ts -g scanned`: an empty text layer, and white where the two pictures belong; with the fax decoder alone left out, white for that one.
