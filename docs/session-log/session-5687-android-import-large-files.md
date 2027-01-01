# Session 5687 — A note's large files no longer close Agaric on Android

Issue #8331: importing an Obsidian vault on Android closed the app when one note embedded large files and had a letter outside ASCII.

The cause was the one the issue named.
`collectVaultFiles` read every embedded file as base64, all at once and whatever its size, and they went with the note in one `import_markdown` call.
Tauri sends every Android call through `postMessage`, one Java string, which ART stores in two bytes a letter as soon as one letter is not ASCII.

What changed:

- The files of a folder picked in the system's dialog no longer pass the webview: the note's call names them (`VaultBytes::Listed`) and the backend reads each itself, as it did already to answer `read_adoption_file`. On Android that is every folder import and both restores; on the desktop too, *Open a folder of notes* included.
- A file over the limit is not read. It is sent as left out, with the reason, rather than dropped: the backend then still matches the reference to it, warns by name, and does not take a smaller file of the same name from another folder.
- A file that cannot be read no longer fails its note, and is left out by name. Android's documents provider may list no size for a file (`size` is 0 then), so `folder_import::read` refuses one over the limit from the copy it made, and that too ends as a left-out file.
- What takes a note's files past 512 MB, the backend's limit for one import, is left out by name; before, the whole note was refused. `vault-import.ts` counts by the sizes listed, and `read_listed` by what it has read, for the files Android lists no size for.
- A merge finds the page's own attachments by the bytes of the files, so a file left out would have turned a page's working link into a path to nothing. It is matched by the id an export puts in its path, or by a name only one of the page's files has.

The first build sent each large file ahead of its note in a call of its own. An emulator with 2.5 GB of memory showed that is not enough: the webview keeps the text of every file that passes it, 1.9 GB after 528 MB of files, and Android closes the app. That command is gone again. With the files read by the backend the same emulator took a note of 528 MB and eight more of 48 MB each, and named the one file past the limit.
Its export then closed the app, since the ZIP goes out through the webview in one string: #8341.

Evernote and Joplin notes hold their files in the webview already, so those still go with the note. On Android the first 50 MB of one note's do, and the rest are left out by name.

Beside it: `/meeting` read a picked recording of any size; it now refuses one over the limit before reading it, as the other attach paths did already.
Android's share sheet takes text only.

The PR's first CI run failed on two things that were on `main` already, both fixed here:

- **The pairing scanner read barcodes.** `html5-qrcode` looks for every format it knows unless told otherwise, and took part of a moving QR code for the barcode `04003700`; the dialog put that in its first word box and *Pair* stayed off. `QrScanner` asks for QR codes only.
- **`e2e/block-select-cursor.spec.ts`, "in a narrow window Tab …"** pressed Tab before the row had the focus back from the menu's sheet. It waits for the focus now.

Shown red:

- `scripts/android-e2e-folder-import.mjs` from this branch on an emulator running `main`'s code: "the import did not say 'Imported 3 pages'", and the log has the app's process dead.
- `npx vitest run src/lib/__tests__/vault-import.test.ts` before the change: 5 failed, on the files read and the payload.
- `just falsify`, each with the test it should fail: the size check, the 512 MB limit, Android's 50 MB, the handing over of a listed file and its own limit, the `/meeting` check, the left-out branch of the ingest, and the merge's match by id, by name, and by a name two files have. On the real backend, an import that reads no listed file, and one that takes a file it cannot read as empty.
- `read_listed_leaves_out_what_goes_over_the_limit_8331` without the running total, and `e2e/qr-scanner-camera.spec.ts`, "a barcode in front of the camera …", with every format on.

Suites run: every vitest file on the first build, and the related ones, the nextest tests on imports, attachments, adoption and bindings, and the import and adoption specs on the real backend on the last. The full end-to-end lanes are CI's.
