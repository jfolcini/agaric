# Session 5677 — a pairing code is read on a phone without Google's barcode module

#8311: on such a phone `BarcodeDetector` exists and finds nothing, and the scanner said "Scanning…" for ever. `QrScanner` now starts html5-qrcode with `disableFlip: true`.

The library (2.3.9) does what the issue says. `foreverScan` scans the picture, and after a miss scans it again mirrored; `Html5QrcodeShim.getDecoder` changes reader at every scan. Two scans a round and two readers, so `BarcodeDetector` only ever gets the plain picture and ZXing only the mirrored one. With the flip off a round is one scan, and the readers take turns on the plain picture.

Why not `useBarCodeDetectorIfSupported: false`: it takes the better reader from every phone that has the module. With `disableFlip` such a phone keeps both. `BarcodeDetector` gets every second frame instead of every one, and ZXing, which could read nothing there before, gets the others.

What the flip was for is a camera whose picture arrives mirrored. The scanner asks for the back camera, and a front one is not known to need it: Chromium's `VideoCaptureCamera2.java` has no mirroring for a front camera (its `getCameraRotation` was not read), and sites that show one mirrored do it themselves. For WebKit no source was found. A camera or driver that does mirror its picture can no longer be scanned through ZXing; the words and the pasted code remain.

ZXing and mirrored codes, measured in Chromium with the library's own copy on drawn codes of 11, 100 and 210 letters, at 3 to 6 pixels a module and five offsets: plain 20 of 20 for each length, mirrored 0 of 20.

## Checks

`PW_PORT=5199 npx playwright test e2e/sync-pairing-flows.spec.ts -g "BarcodeDetector finds nothing"` gives the page a `BarcodeDetector` whose `detect()` answers `[]` and a camera showing a host's code. Without `disableFlip` it is red after 15 s on the first word, `toHaveValue("alpha")`: the scanner never leaves the camera. The camera canvas is the one of the internet-fallback test, moved into `pointCameraAtPairingQr`.

Ran: both scanner specs (24 passed) and `just check-fe` (243 tests). Not seen on a phone, with the module or without.
