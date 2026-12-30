# Session 5511 — The Rust mutants that survived two days of merges

Mutants of the Rust that the pull requests merged between `8eec9b46f7` and `1f0d8c5b5` changed,
without the code #8069 only moved. Of 571, 557 ran: 104 do not compile, 418 were caught by the first
pass, and 35 survived it. No survivor was a fault of the app and none was equivalent.

- Most new tests hold behaviour nobody had written down: a cut of two blocks one of which was put
  back is pasted as copies and leaves that one where it is; a list pasted over a parent's whole text
  leaves no blank version in the block's history; the import's progress counts a page property it
  keeps as text; a tag's value can be set on exactly as many blocks as one undo takes; a repeating
  date in every mode goes on from the date it should; a front-matter list key written twice keeps
  the first list.
- `snap_single_instance` and `get_on_wayland` read the process environment, so their tests start the
  test binary again as a child with it set (the pattern of `skip_library_teardown.rs`).
- New tests catch 26. Six more were caught by tests the first pass left out (`attachment_handover_tests`,
  `headless_bridge`, the conformance fixtures, the undo tests in `history.rs`). A survivor of a run
  with a test filter is a question; ask the whole suite before writing a test.
- Not run: `lib.rs` `run` and `setup_app`, which only the real binary reaches, and what
  `gtk_clipboard.rs` asks of GTK, which needs a display. The two mutants of `read_primary_selection`
  ran and survive for the same reason, and so does `set_spell_check_language`, which sets it on the
  web view: `e2e-tauri/smoke.e2e.ts` covers that one.
- A test that lowers a limit (`with_lowered_cap`) no longer holds the real one. `history.rs` has one
  assertion for the number an undo takes; without it, 792 undo and limit tests passed with no limit.

For the next run on one machine: `CARGO_INCREMENTAL=1` (cloud sessions set 0) takes an engine mutant
from 75 s to 20 s. cargo-mutants builds only the mutated package for its baseline, so `--test
commands` with `--test-package agaric-tests` needs the baseline run by hand and `--baseline skip`.
`--re` and `--exclude-re` do not filter its "delete field" mutants; `-f` does.

Ran: each survivor again on this branch, then every test of the modules it touches in `agaric-store`,
`agaric-engine`, `agaric` and `agaric-tests`, and `just clippy`.
