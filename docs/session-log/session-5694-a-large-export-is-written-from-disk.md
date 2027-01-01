# Session 5694 — a large export is written from disk

#8341: *Export this space* on a space with about 860 MB of attachments closed Agaric on a phone with 2.5 GB of memory and left no ZIP. The webview read each attachment into JavaScript, JSZip held them all, and the finished ZIP went back to Rust as one base64 string.

The webview still builds the ZIP, without the attachments. It sends that and a list of `{ attachment_id, path }` to `save_export_zip`, which writes it to a file and appends each attachment from disk, one copy buffer at a time. The `zip` crate does the appending (`ZipWriter::new_append`); nothing in the tree wrote a ZIP before.

What was not obvious:

- **Whether a file can be read is still asked before its page is written.** A page keeps the `attachment:` link of a file that has not synced yet, and the report names it. `check_attachment_file` reads the file through in Rust and sends nothing back.
- **A file that goes missing between that check and the copy fails the whole export.** Its page already links to it, so a ZIP without it would be wrong without a word.
- **There is one way to save an export now, on every platform.** The webview's own download needs the whole ZIP in the webview. So Linux and Windows write to Downloads through the backend, as macOS and Android did, and the toast names the file everywhere.
- **A file has its real name only once it is complete.** Until then it is `agaric-<ulid>.part`, and a failed write removes it. On Android that file is in the app's cache, `FileSavePlugin.kt` copies it into Downloads, and the next start clears one the app was closed on. An app killed during that copy leaves Android's own hidden pending file, which Android removes after a week; on a computer it leaves the `.part`. So Android needs twice the export's size while it runs.
- **Android reports a full disk as a Java message.** `ENOSPC` in it becomes the error kind that the "no space left on this device" toast reads; before, a full phone said only that the export failed.
- **The attachments' folders stay in the ZIP as entries**, as JSZip wrote them.
- **The other callers of `saveBlob` keep it.** A page is its Markdown, a diagram its SVG, the bug report's logs are capped, and one attachment is at most 50 MB. They get the `.part` name and the full-disk message too where the backend saves them.
- **`cargo` moves unrelated edges of the lockfile when a crate is added.** It pointed a dozen packages at other `windows-sys` and `syn` versions. The committed lock is `main`'s plus `zip` and `typed-path`, which `--locked` accepts.
- **The headless app loads the file-save plugin**, or every save on the bridge fails on a state nobody manages. The bridge's home is its own folder, so a spec's export does not land in the developer's Downloads.

Shown red, each on its named assertion, with `just falsify`:

- `npx vitest run src/lib/__tests__/export-graph.test.ts src/lib/__tests__/attachment-utils.test.ts src/components/settings/__tests__/DataTab.test.tsx`: no check of the file before its page is written, no folder entry, a wrong id in the list, the list not sent to the backend.
- `cargo nextest run -p agaric --lib -E 'test(downloads::) + test(file_save::) + test(export_zip::)'`: `ENOSPC` not read, a leftover of a closed app kept, a failed write's file kept, no bytes copied, no date, a `.part` that never takes its name.

On an emulator with 2472 MB of memory (Android 16), 18 files of 48 MB imported and then exported: `main`'s build died 20 s after the press with Downloads empty. This one stayed at about 130 MB, and the ZIP was there after ten seconds with every entry sound. With room for the staged ZIP and none for its copy, the app named the full disk and left nothing (run 53181779102). `scripts/android-e2e-export.mjs` repeats it after the folder import's 85 MB in `android-launch-smoke.yml`.
