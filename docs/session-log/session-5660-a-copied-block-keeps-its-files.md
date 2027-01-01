# Session 5660 — a copied block keeps its files

A block copied and pasted in Agaric lost the files attached to it, and *Duplicate* lost them too: the copy was the block's lines, and the Document dialect names a block's own files only in an export. `docs/features/editor.md` promised the opposite.

**What a copy carries.** `get_blocks_source` now ends each block with the export's `attachments:: [name](attachment:<id>)` line, for all the block's files, those its text shows included. `paste_blocks` reads that line in a copy of blocks alone (`read_copied_blocks`); the same line in text from elsewhere stays text. The paste and `duplicate_block` then write an `add_attachment` for each file (`CopiedFiles`), with an id of its own and the source's `fs_path` and hash. Nothing new was needed for the rest: one file on disk may have several rows already, the cleanup keeps it while any row names it, and another device asks for it as for any attachment.

**Why the files in the text are copied too.** #7982 lets a block show a picture another block owns, and hands the file over when the owner is purged. That would leave a whole-block copy depending on its source: a file removed from the source is gone from the copy. So the copy owns every file its source owns, and its text, and in a duplicate the PDF a highlight is in, are rewritten to name the copies. (A pasted highlight has no place in its PDF, as before: the clipboard never carried it.) No second picture shows below, since the text names the block's own file. A few words copied with a picture in them, and a file a block outside the copy owns, go on as before.

**The report was Android's.** *Paste* in the block menu there reads only text. `readText` gives the last copy's Document text, but it was then pasted as text from elsewhere, which also kept task states and properties as text lines. `readClipboard` now gives that copy's HTML with it, so it pastes as the blocks it holds. *Copy as plain text* has no HTML and stays text.

**Other apps get what they got.** `withoutFiles` takes the line out of the HTML, the plain text, *Copy as Markdown*, *Edit as Markdown* and a paste into a list or a table inside a block, where no block is made to hold a file.

**A copy of what is shown** (a highlight over blocks, a selection in page mode that starts or ends mid-block) has no property lines. It takes the files of the blocks it holds to the end, with the width, alignment and caption of the picture.

Not done: a template's copies and a repeating task's next occurrence still have no files. Both make new work from a pattern, and nobody asked for the files there.

**Tests.** Red first, on the unchanged code: `just test-be -E 'test(copied_files_tests)'`, 6 of 7 failing with the copy holding no files (`text_from_elsewhere_naming_a_file_stays_text` holds either way). `e2e/copied-attachments.spec.ts` was shown red on the bridge by writing no attachment for a copy (`just falsify src-tauri/src/commands/pages/markdown_copied_files.rs 'for (copy, source) in files {' 'for (copy, source) in files.into_iter().take(0) {' -- just e2e-bridge e2e/copied-attachments.spec.ts`). On the frontend, `just falsify` with the vitest file of each: the HTML given to a text-only paste (`use-block-paste.ts`), the picture's layout (`block-clipboard.ts`), a block selected in part (`page-copy.ts`) and one highlighted in part (`highlight-copy.ts`).
