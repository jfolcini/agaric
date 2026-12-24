# Session 5246 — Search ignores accents

The maintainer chose "Searching cafe also finds café" for 1.1 and approved migration 0143 for it, and that migration alone.

- **0143 makes `fts_blocks` again** with `remove_diacritics 1`, 0131's index on its content table with it, and deletes the `derivation.fts_strip` record. The boot check that rebuilds a stale derivation then fills the index; nothing new was needed for a start that is cut short, since the rebuild marks its record unfinished before it clears (`a_cut_short_fts_rebuild_reruns_at_the_next_boot`). Until the rebuild is done a search answers from what is indexed so far. There is no notice of that in the app.
- An index that is both stale and empty was scheduled twice at boot, and the second rebuild emptied what the first had filled. `boot_cache_gating` skips the empty check when the strip was stale.
- **Bundled SQLite folds ASCII letters only**: `é` is `e`; `ø`, `ł`, `ß`, `ά` and `й` stay. `without_accent` (`agaric-core/src/text_utils.rs`) is the Rust copy for everything the tokenizer does not do itself, and a test compares the two over the whole BMP through `fts5vocab`. Four letters differ and are named there.
- **Short terms** go through `LIKE`, which knows no accents. `GLOB` with a class per letter does, but is many times slower, so it runs only on a text that is not all ASCII. The former case forms are part of the same classes. Where most blocks hold an accent, a two-letter term few blocks hold can pass the 200 ms target.
- **Highlights**: the snippet's marks come from FTS5 and cover the accented letters as they are. The offsets of short terms and of the toggles are found in `Shown::without_accents`, which maps each letter back to its base and its combining marks.
- ***Match case* and *Whole word* still ignore accents**: each narrows by the one thing it names. Regex stays literal and is the way to tell accents apart.
- Operators are looked for before the accents go, or the Danish `ånd` would turn into `AND`.
- ***Link it*** in Incoming mentions reads the same index, so it met mentions its own pattern could not find. It ignores accents now and takes the whole letter, combining marks included. A mention with the title's own accents is taken before any other: *papa* and *papá* are two words, and the first draft linked the wrong one. The title is not put in NFC, since the note's text is not either; the independent review found both.
- The browser mock folds as the index does; the *Contains* steps of `query_backlinks_grouped_filters.json` hold the two together.

Left as they are: find in page and both replaces, regex, `path:` globs and property values tell accents apart; so do accented Greek and Cyrillic letters everywhere the index is asked. The pickers, the palette's lists and the Pages filter already ignored accents, through `fold-for-search.ts`. Two letters with a combining mark between them that composes with neither are missed by a two-letter term.

`COMPARISON-OBSIDIAN-MATRIX.md` still says "matching is not accent-insensitive" (the *Engine* row): the comparison is kept elsewhere.

**Reds**

- `remove_diacritics 1` out of 0143: `fts_blocks_0143_is_empty_and_ignores_accents`, `the_released_vault_finds_an_accented_word_without_its_accent` (the 1.0.12 vault, booted), `search_ignores_accents_and_marks_the_accented_letters`, `accent_folding_matches_the_index_tokenizer`.
- The accents left on in `post_filter_row`, in `highlight_short_term_rows`, in `parse_query`, or `glob_spellings` answering `None`, one at a time: `a_short_term_ignores_accents_as_a_longer_one_does`, and `search_ignores_accents…` for the first.
- The boot gate's `if` made `true`: `an_index_a_migration_emptied_is_rebuilt_once` counts a second rebuild.
- `plainLetters` and the combining-mark half of `termPattern`, one at a time: the `"Link it" ignores accents` cases. The preference for the title's own accents, and an NFC title: the *papa* and *Йод* cases.
- The mock's fold: `fts-text`, `links-fts-strip` and the conformance fixture.

- `remove_diacritics 1` out of 0143, on the bridge: `e2e/search-toggles.spec.ts -g accents` finds *a cafe there* alone.

Each with `just falsify <file> <old> <new> -- <the suite>`.

Edited assertions: `fts-text` and `links-fts-strip` pinned that the mock tells accents apart, as the index did; *Link it* pinned that a page *cafe* leaves a decomposed *café* alone, which it now links whole; `whole_word_counts_every_letter_as_a_word_character` runs the literal pattern on a text without accents.

Ran: the related nextest and vitest suites, the conformance fixtures, clippy, and `search-toggles`, `search-results`, `search-replace`, `search-shown-text-6277` and `unlinked-references` on the bridge. The full lanes are CI's.

Timings at 100K blocks, `query_bench` against `main` in turns: `rebuild_fts_index` about 2.9 s on both, `search_fts` about 20 ms on both. `bench-slo` on the branch is within every budget, the two-letter probes included; its texts are ASCII. Two-letter terms on accented text were timed outside the repo only: 0.1 to 0.4 s for a term few blocks hold.
