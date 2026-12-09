# Session 4747 — e2e coverage of the Settings Data, Sync and Properties controls

The second of two PRs for the settings area of #7343 (session 4720 has the first, #7354). This one covers Settings › Data (import buttons, the running import and its result, the merge and restore dialogs, the Markdown mirror and adopting a folder, the daily snapshot), Sync & devices with the pairing dialog, and Settings › Properties.

## A defect the coverage found

The import result's View button, and the success toast's View action, did nothing. `goToImportedPage` (`src/components/settings/useImportRunner.ts`) resolved the imported title through `resolve_page_by_alias`, which searches only `page_aliases`, and an import never adds its title there. It now uses `resolve_page_title`. The bridge test "Show all lists every warning, Show less the first five, and View opens the page" was red before the fix. Two vitest suites had mocked the alias lookup returning a hit, which is how the bug passed them; their mocks now name `resolvePageTitle`, and the DataTab View test's call assertion changed with them.

## Rows dropped, skipped or left

- Export all spaces: already covered. `import-formats.spec.ts`'s whole-vault export test clicks the button through `exportZip` and reads each space's `space.json`; the inventory's "click not driven" was wrong.
- Mirror "Show the setting" beside a held failure: already covered by `mirror-settings.spec.ts` "Show the setting, clicked, shows the ask switch focused".
- Rename option Save: already covered by `properties-table-and-refusals.spec.ts`.
- Edit address Cancel, Copy passphrase, Retry camera, Search properties clear, Task cycle help, Snapshot Open folder: L rows the area report recommends skipping.
- The Obsidian button calls the system folder dialog on desktop, so the test answers it with `stubFolderPick`; its phone branch (the hidden input) is not driven.

## Lanes and mock limits

- Import, mirror and properties tests run on the bridge (their specs are on `REAL_BACKEND_SPECS`; the mirror and adopt ones are `@real-only`). A running import and an adopt import are held mid-run by wrapping `__TAURI_INTERNALS__.invoke` in the page, so Cancel is deterministic.
- Sync & devices runs on the mock. There `start_sync` never moves `synced_at`, so Sync all is shown by each row's own progress line. Cancelling a joiner's wait still pairs on the mock: the close reload reads `list_peer_refs` before `cancel_pairing` lands, which the mock's handler header assumes cannot happen. The real backend pins a peer only after an authenticated connection, so the test asserts only that the dialog closes.
- The Properties date and url editors are asserted in a page's Properties table; the block drawer shows both as plain text fields.
- The snapshot day picker and "Restart now" run on the real binary (`e2e-tauri/snapshot-restore.e2e.ts`). The day test turns the first case's snapshot into yesterday's before the next boot takes today's, so the two days differ by a page only the newer holds; no marker can live only in the older one, since the vault only grows between snapshots. Restart now is shown by the quarantine coming back, which only a boot replay does.
- Locally, WebdriverIO ran in this container after installing `webkit2gtk-driver xvfb dbus-x11 openbox xdotool` and tauri-driver at its pin, with the app built from a plain shell and `WDIO_SKIP_TAURI_BUILD=1`, as `e2e-tauri/AGENTS.md` describes.

## Tests and the mutation that turned each red

- Choose files, Evernote, Joplin, bibliography buttons: each `onClick` a no-op (no file chooser event). Obsidian: the folder-dialog call dropped.
- Import Cancel: `cancel` a no-op. Show all a no-op, Show less stuck expanded. View: `goToImportedPage` not called. Merge dialog Cancel and Restore dialog Cancel: each answering yes.
- Mirror Copy attachments: the switch's handler pinned off, then pinned on. Read-in Keep it off: closing the dialog turning read-back on. Adopt Not now: dismiss adopting. Adopt Cancel while importing: `cancel` a no-op.
- Sync all: the handler returning at once; the button shown with one peer. The scheduled sync also calls `start_sync` for every peer, so the test counts only calls with `userInitiated`; counting every call let a no-op Sync all pass, which the independent review caught. Load error: Dismiss and Retry each a no-op. Joiner: Show my code instead, entry-form Cancel and waiting Cancel each a no-op. Unpair in the pairing dialog a no-op. Copy device ID writing an empty string. Got it a no-op, and its acknowledgement held in component state instead of the preference.
- Snapshot: the day Select ignoring the pick (the newer day restored); restore Cancel requesting a restore; Restart now not relaunching.
- Properties: a new definition created as text; an option moved down going up; the sheet's Cancel saving; rename Cancel a no-op; the semicolon choice sending comma and the none choice sending semicolon; the preview tab pinned to each side; Merge, Change type and Unfit Cancel each committing; Convert's time ignored; Convert Back and Move Back each a no-op.

## Checks

- The changed specs on the mock and the bridge-listed ones on the bridge (`AGARIC_E2E_BRIDGE` set to a bridge built from main with no Rust change since).
- `e2e-tauri/snapshot-restore.e2e.ts` with `just e2e-real`'s steps run by hand: 5 passing.
- `npx vitest run src/components/settings`, `npm run typecheck`, `oxlint`, `oxfmt --check`.
