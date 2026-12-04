# Session 4661 — Microsoft Store badge

The README's badge row gets Microsoft's "Download from the Microsoft Store" badge beside the Snap Store one. It links the Store listing with `?mode=direct`, which opens the Store app on Windows rather than the web page. The badge SVG is 44 px tall, so it carries `height="20"` to sit in the row. Microsoft's script badge, which installs in one click, cannot run in a README because GitHub strips scripts.

The Store listing itself changed only in Partner Center: en-US, es-ES, German and French each got six captioned screenshots, poster, box and hero art, an 18-item feature list, keywords and a 32 s trailer. The update passed certification the same day. A Store trailer needs a stereo audio track, or Partner Center refuses it with error 12204.

Suites run: `prek` on the changed files.
