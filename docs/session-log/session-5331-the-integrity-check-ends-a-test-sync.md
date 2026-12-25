# Session 5331 — the integrity check ends a test's sync

*App health* compares every row and derived table with a rebuild. The sync tests compared the two devices with each other, so a fault both had, or one in a derived table, passed. The tests that sync two devices end in `settle()` in `two_device_move_tests.rs`: it now runs that check on both. `pull` there also stores the peer's op log, as a session does.

It found four faults of the app, all fixed here:

- **"Last edited" of a page stayed old when a sync brought blocks to it.** An op raises the page its block is on when it lands, and nothing raised the page the block went to later.
- **A block that goes to the Trash with one another device deleted stayed in the search index** (`written` in `import_and_project_saving` now lists it).
- **Such a block kept its inherited tags.** A local delete drops them; an import did not.
- **An alias written while another device took the page out of a space still claimed its name there.** After a pull that broke off, removing the alias could hand it back to the page.

Decisions:

- `two_device_move_proptest.rs` uses `settle_unchecked`: it takes about 40 s of its 60 s without the check. Eight runs with the check on found nothing more.
- The file counts are left out of the check: these tests send no file and run no cleanup.
- The end-to-end sync peer (`src-tauri/diagnostics`) does not run the check. It runs only in the real-binary lane, which this session did not try.
- The two alias fixtures claimed aliases for pages the document did not hold; they create the pages now.

Found and left: `nothing_written_on_pages_another_device_moves_is_lost_7775` fails on main too with 1000 cases instead of 48. A moves a page to another space and back; B's pulls break off between the two and B edits a block of the page after each; B's last edit is lost.

Each fix was broken once and a test went red, but for one line: `taken_to_the_trash` also lists what went to the Trash in another space's document (`elsewhere`), and no test reaches that. Give it a test or take it out before this merges.
