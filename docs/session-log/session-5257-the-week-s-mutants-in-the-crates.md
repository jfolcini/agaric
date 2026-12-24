# Session 5257 — The mutants in the crates before 1.1.0

The maintainer asked for every mutant to be killed before 1.1.0. This is the Rust of `agaric-core`, `agaric-store`, `agaric-engine` and `agaric-sync` that changed in `89da68ae5..e5ed21fc4`, outside the files of the weekly lane, plus the store lines of #7825, which merged meanwhile. The weekly lane's own files run in CI (51579170710); of those, only the `agaric` package is in this log.

## What survived

21 of the 205 mutants, no bug among them and nothing to accept:

- **`without_accent`, 12 of 14.** Search moved the folding of accents down to `agaric-core`, and its test, which compares it with the index tokenizer, stayed in `agaric-store`. A mutant runs its own crate's tests only. It now has a table of letters and marks in its own crate.
- **The pattern of a word under three letters, 6.** Nothing searched for two short words at once, so the second could read the first one's bind. Two more change what is found: `e^` lost "é^", and `ß` found any capital S. The same search test now asks for all three. The last three write the ranges of the `GLOB` class out letter by letter: the matches are the same but the scan is slower, so a test holds the pattern.
- **`on_left_out` and `note_left_out`, and `forget_refused_offers`.** Tested from the app crate alone; each has a test where it is written.

The weekly lane's `agaric` shards left one that `mutation-accepted.tsv` does not hold: `fold_template_pages`, in the oracle that checks the agenda caches, could take a page for a template because of `template: Daily`, or because any property of it is `true`. The fixture's ordinary page now has both. Red: `just falsify src-tauri/src/reconciliation_oracle.rs 'keys.contains(&p.key.as_str()) && p.value_text' 'keys.contains(&p.key.as_str()) || p.value_text' -- bash -c 'cd src-tauri && cargo nextest run -p agaric --lib agenda_cache_reconciles'`.

## How it was run

`scripts/mutants-diff.sh --range 89da68ae5...HEAD`, with the app crate and the weekly files excluded by `-e`, one lane for sync and one for the rest. A sync mutant that breaks the file exchange makes 70 tests wait out their timeout, twelve minutes each: `-- --fail-fast` cut that to one or two. The failing test of each kill was read: none is a build failure, and none is a test failing from load.

`cargo mutants` changes no SQL, so it lists nothing in `cache/agenda.rs`, `cache/tags.rs`, `spaces.rs` or `block_ops.rs`, whose changes since the base are SQL or tests.
