# Session 5256 — The app crate's mutants before 1.1.0

Every mutant on the lines of `src-tauri/src/` that changed in `89da68ae5..e5ed21fc4`, without the files the weekly lane tests (`db/recovery/engine.rs`, `reconciliation_oracle.rs`, `repair.rs`, `repair/`).

## The run

`cargo mutants --in-diff` lists 257. As in sessions 5095, 5131 and 5158, one build held them all, each behind an environment variable. A first run of the unmutated build (4319 tests passed) noted which mutants each test reaches, and each mutant then met only those tests, up to the first that failed. An operator is swapped as text over its whole chain, as the tool does: `a && b && c` with its first `&&` swapped is `a || (b && c)`.

80 do not compile. Four of those are in the macOS app menu, which no Linux build holds: `tauri`'s `Menu` has no constructor without the app, no `Default` and no `FromIterator`. Of the 177 others the Rust tests killed 163.

The nine the Rust tests cannot reach are the tray and two boot phases (`spawn_background_tasks`, `wire_sync_daemon`). Session 5158 left that class to the real-binary specs without running them on each mutant. This time the app was built with the same switch and the specs ran on each: `keep-running.e2e.ts` is red for eight and `sync-two-device.e2e.ts` for `wire_sync_daemon`, each in a case about what the mutant breaks. A tenth, below, stayed green.

## The five that lived

- **A page that is loading.** The app stops waiting for a page's answer when a page *starts* to load. With *finishes* in its place the spec stayed green, because it held `about:blank`, which finishes at once. It now holds a page whose image is never answered, and closes the window there.
- **Showing the window wakes the sync daemon.** The test of `sync_daemon_lifecycle` saw that a hidden window does not stop the daemon, which hooks tied to nothing also satisfy.
- **`list_block_tags_in_page`**, the read behind the tag chips: only its inner function was tested, not the command.
- **Which edit names declined links to read again.** With `||` for `&&` any property edit paid for the scan that only a move to another space needs. The answer to the user is the same, so the test asks the function.
- **A page title in an agent's read** stays as it is stored, a token in it included. Nothing read a title that holds one.

No production code changed, no bug was found, and nothing went into `mutation-accepted.tsv`.

## Reds

- `just falsify src-tauri/src/lib.rs 'app.never_backgrounded()' 'Default::default()' -- bash -c "cd src-tauri && cargo nextest run -p agaric --lib -E 'test(sync_daemon_goes_on_while)'"`: "the shown window wakes the daemon".
- `just falsify src-tauri/src/commands/tags.rs 'list_block_tags_in_page_inner(&pool.0, &page_id)' 'list_block_tags_in_page_inner(&pool.0, &PageId::from_trusted("X"))' -- bash -c "cd src-tauri && cargo nextest run -p agaric-tests -E 'test(the_tags_on_a_pages_blocks_cross)'"`: an empty list for the one row.
- `just falsify src-tauri/src/mcp/handler_utils.rs '!is_content || key' '!is_content && key' -- bash -c "cd src-tauri && cargo nextest run -p agaric --lib -E 'test(read_tools_keep_a_token)'"`: `About [[Marta]]` for the stored id.
- `just falsify src-tauri/src/db/command_tx.rs $'SetProperty.as_str()\n                && serde' $'SetProperty.as_str()\n                || serde' -- bash -c "cd src-tauri && cargo nextest run -p agaric --lib -E 'test(only_a_space_move_names)'"`: the due date's edit names a block too.
- `just falsify src-tauri/src/tray.rs 'payload.event() == PageLoadEvent::Started' 'payload.event() != PageLoadEvent::Started' -- just e2e-real e2e-tauri/keep-running.e2e.ts`: "closing ends the process at once while a page that is loading does not listen yet" fails, twelve cases before it green. Run here in the build with the switch, on and off.

The four Rust survivors, and four killed before in chains of `&&` and `||`, went through the real `cargo mutants` as well: all eight caught.

Ran: `just clippy`, `cargo nextest run -p agaric -p agaric-tests`, `npm run typecheck`, `keep-running.e2e.ts` (green), and `sync-two-device.e2e.ts` on the unchanged app, green but for the sync address no cloud container has.
