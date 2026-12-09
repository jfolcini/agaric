# Session 4746 — e2e coverage of filter forms, canvas, media, toasts and dialogs (#7343)

Issue #7343 inventoried every control without an end-to-end test; this session took the rest of the `chrome` area after session 4750: the report's scenarios S3 and S8 to S12 and its graph rows. Each row was re-checked against `main` before building; each new test was shown red by breaking the code it covers.

## Fixed

- **The batch Trash toast counted blocks, not pages.** `PageBrowserBatchToolbar.tsx` showed the command's `deleted_count`, which counts every block the cascade trashed, so trashing two pages said "Moved 9 pages to Trash". It now counts the selected and cascaded page ids. Red first: `pages-browser-happy-paths.spec.ts` › "Undo on a batch Trash brings the pages back, and the Trash holds none of them" found no "Moved 2 pages to Trash" toast on `main`. The review then found the Undo toast still counting the selection, so one page with a nested page read "Moved 2 pages" then "Restored 1 page"; the Undo path takes the same count. A vitest in `PageBrowserBatchToolbar.test.tsx` pins both toasts with a nested page and a `deleted_count` above the page count: red on the Undo count before that change, and on the Trash count with `deleted_count` restored.

## Found, not fixed

- A toast under a modal cannot be clicked until the modal closes: the History sheet covers the restore's Undo, and a failed page delete leaves its confirm open over the Retry toast. The tests close the overlay first.
- Retry on a view's crash panel does not recover a crash caused by cached query data (`staleTime: Infinity` keeps the bad rows), so the crash test lifts a page-editor fault instead. A malformed response is not a realistic source.

## Rows and the mutation that turned each test red

Bridge lane, in specs on `REAL_BACKEND_SPECS`:

- Add-filter forms (`search-filters.spec.ts`): State with Back and Exclude, Priority, Due date and Scheduled date through both shapes of the shape Select, Property. Each asserts the chip, the result ids, and that typing the chip's token lists the same ids. Mutations: Exclude written as include, the priority value forced, the shape `onValueChange` forced to comparison, key and value swapped, `backToMenu` emptied; each red at the chip text or at the form still showing.
- Graph (`graph-happy-paths.spec.ts`): Exclude journal pages removed and added back through Add filter, and a Yes/No filter with both answers. The filter's `value` forced; red at the node labels.
- Canvas connector toolbar (`canvas-connector-style.spec.ts`): colour swatch, No color, Label and Delete, each after leaving the page and returning; Ctrl+Z brings a deleted connector back. The swatch writing `null`, `editLabel` and `removeSelected` emptied; red at the stored edge, the label field's focus, the edge count.
- Audio (`attachments.spec.ts`): Play and Pause flip `paused`, the speed button cycles `playbackRate`, Download saves the uploaded bytes under the file's name. `audio.pause()`, the rate write and the filename changed; red at each.
- Meeting toast Undo (`meeting-attachments.spec.ts`): the Undo emptied; red at the meeting page still listed.
- Toast Undo after a history restore (`block-history-sheet.spec.ts`), after a batch Trash, after a saved-view delete, Undo and Retry after a page delete (`pages-browser-happy-paths.spec.ts`): each handler emptied or cut to part of its ids; red at the restore toast or the page list.
- Revert agent session, with Cancel (`agent-access.spec.ts`): the revert cut to the first op; red at the block text. Cutting to the last op stayed green, since reverting the older edit alone restores the text.
- Page source Delete all, with Cancel (`page-source-edit.spec.ts`): the confirm not submitting; red at the editor still open.

Mock lane:

- Image size presets, caption and the resize toolbar's keyboard toggle (`image-lightbox.spec.ts`): the `image_width` and `image_caption` keys renamed, the Enter handler forced open; red at `max-width` and the caption after reopening, and at the toolbar still showing.
- View crash panel Retry and Report, app crash screen Report and Reload (`view-crash-panel.spec.ts`): the app crash is reached by giving `list_spaces` a malformed name and re-reading it on `sync:complete`, which crashes the space switcher outside every view boundary. Retry kept the error, Report sent a generic message, the title left empty, Reload emptied; red at the panel, the report's title, the crash screen.
- Toast actions (`chrome-toast-actions.spec.ts`): Retry sync, Review on set-aside sync changes, Open Trash on text a sync kept, Open History on pages a sync renamed, Retry on a page that failed to load. Each action emptied or sent to the wrong view; red at the sync session count, the view heading, the loaded block. Retry sync first stayed green because the backoff tick started a session by itself; the test pauses the clock.
- Install & restart (`settings-help.spec.ts`) and Open releases on Android's launch notice and on a sync refused for an older version (`android-phone.spec.ts`): `relaunch()` and `openUrl` removed; red at the install steps and the opener call.

## Review

The independent review showed the Delete all test's persistence half could not fail: after reopening, its checks that the blocks are gone ran before any block rendered. It now waits for the one empty block an emptied page gets; with Delete all discarding and the check before reopening removed, it is red at that count (5 blocks). A negative toast check in the Install test that passed at once was deleted.

## Dropped

- Already covered: New meeting template select (`meeting-attachments.spec.ts`), PDF highlight from a selection (`pdf-highlight-blocks-6629.spec.ts`), GitLab Remove (`settings-integrations.spec.ts`), Mirror adopt's Keep it in place (`mirror-adopt.spec.ts`), the storage failure banner's Dismiss (`error-scenarios.spec.ts`), and ConfirmDialog Cancel in the page delete, tag delete, history revert, page source discard, Empty trash and journal note families.
- Snapshot restore stays on WebdriverIO (`e2e-tauri/snapshot-restore.e2e.ts`). The app crash screen's real process relaunch is the process plugin's; a render crash cannot be injected into the real binary.
- Graph Cancel and Retry, the audio seek bar, PDF Previous page and the lightbox's Open externally: the report's § 3 skips them.

## Ran

Mock: the five mock specs, 30 green. Bridge: the nine bridge-listed specs touched, 116 green. `npx vitest run src/components/pages` (1049), `npm run typecheck`, oxlint, `prek run --from-ref origin/main`.
