# Session 5687 — A note's large files no longer close Agaric on Android

Issue #8331: importing an Obsidian vault on Android closed the app when one note embedded large files and had a letter outside ASCII.

The cause was the one the issue named.
`collectVaultFiles` read every embedded file as base64, all at once and whatever its size, and they went with the note in one `import_markdown` call.
Tauri sends every Android call through `postMessage`, one Java string, which ART stores in two bytes a letter as soon as one letter is not ASCII.

What changed:

- A file over the limit is not read. It is sent as left out, with the reason, rather than dropped: the backend then still matches the reference to it, warns by name, and does not take a smaller file of the same name from another folder.
- The first 16 MB of a note's files go in the note's own call as before. Each file past that goes ahead of it in a `stage_vault_bytes` call, whose text is ASCII only, and is read only once the one before it is sent.
- A file that cannot be read no longer fails its note. Android's documents provider may list no size for a file (`size` is 0 then), so `folder_import::read` refuses one over the limit from the copy it made, and that too ends as a left-out file.
- What takes a note's files past 512 MB, the backend's limit for one import, is left out by name; before, the whole note was refused.

A cap on what one Android note may bring would have been smaller, but a merge finds the page's own attachments by the bytes of the files, so a file left out for room would have turned working links of a page back into paths.

Beside it: *Import folder*, *Import Obsidian vault* and both restores are one path, and Evernote and Joplin notes send their files the same way, so all have the fix.
`/meeting` read a picked recording of any size; it now refuses one over the limit before reading it, as the other attach paths did already.
Android's share sheet takes text only.

Shown red:

- `npx vitest run src/lib/__tests__/vault-import.test.ts` before the change: 5 failed, on the files read and the payload.
- `scripts/android-e2e-folder-import.mjs` from this branch on an emulator running `main`'s code: "the import did not say 'Imported 3 pages'", and the log has the app's process dead. With the fix the same script passes: three pages, 45 and 40 MB attached beside an accent, the 94 MB file named.
- `just falsify` on the size check, the inline budget, the 512 MB limit, the `/meeting` check, the left-out branch of the ingest, a claim that hands no bytes over, one that empties nothing, and (on the real backend) an import that claims nothing.

Suites run: every vitest file (the i18n catalogue relates to all), the nextest tests on imports, attachments and bindings, and the import specs of `e2e/` on the mock and on the real backend. The full end-to-end lanes are CI's.
