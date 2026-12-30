# Session 5543 — a property filter ignores capital letters in every alphabet

A filter on a property text ignored case from a to z only, so `prop:school=école` missed *École*. *Is*, *contains* and *starts with* now ignore the case of every letter, on every surface that compares a property text: search, query blocks, Advanced query, backlink filters, and the blocks listed by property.

**How it compares.** SQLite folds ASCII only, in `NOCASE` and in `LIKE` alike. The repository had two ways past that, and both are used:

- *Is* goes through a collation, `IGNORE_CASE`, registered beside `TEXT_ORDER`. Like that one it is for queries only, never for an index or a column.
- *Contains* and *starts with* go through the `GLOB` that the search for one or two letters already wrote (`glob_spellings`), here without the accents. A value of ASCII letters alone keeps its `LIKE`.

Both read one table of letters, `agaric-core/src/text_case.rs`; the mock's `foldCase` mirrors it. The list of blocks by property seeks an index by the range the case variants lie in, which now comes from that table too.

**What it does not do.** An accent still counts (`ecole` is not *école*), the options of a select are still told apart by case, and the order of a sort is as it was. A letter equals another only one for one: `ß` is `ẞ` but not `ss`. `path:`, tag name prefixes and page aliases fold ASCII only, as before.

**What it costs.** `query/scale_tests.rs` now gives each of its 100,000 blocks a text and filters by it. Medians of three runs each, before and after in turns on one machine, with optimised code:

| Filter | Before | After |
| --- | --- | --- |
| *is*, ASCII | 233 to 249 ms | 245 to 248 ms |
| *is*, accented | 229 to 250 ms, 25,000 found | 269 to 276 ms, 50,000 found |
| *contains*, ASCII | 240 to 248 ms | 227 to 237 ms |
| *contains*, accented | 231 to 240 ms, 25,000 found | 258 to 275 ms, 50,000 found |

The ASCII rows differ by less than the runs scatter. An accented one takes a tenth to a fifth longer and finds twice as many. In a debug build *is* looks 40% slower, because the collation is Rust and runs unoptimised there: measure this one with `--config 'profile.test.opt-level=2'`.

**Red once each**, with `node scripts/falsify.mjs <file> <old> <new> -- <command>`: `fold` without the letters beyond ASCII, `like_test` that never writes a `GLOB`, *starts with* that keeps the leading `*`, `case_ranges` that reads ASCII cases only, and one that reads the first letter in one case; in the mock, `foldAsciiUppercase` in place of `foldCase`, once in `sameText` and once in `propertyLikeMatches`. The bridge spec in `search-filters.spec.ts` is red with the first of these.

**Ran:** the Rust workspace (9,367), the related Vitest files (36,768), typecheck, lint and clippy; on the bridge `search-filters`, `query-typed-conditions` and `advanced-query-facets` (47), and the two new tests 20 times each under load. Not run here: the whole browser lanes, which are CI's.

**Letters beyond a to z in property names were not built.** The question was what version 1.1.2 does when a sync brings it such a name. A 1.1.2 device took one in a real sync session, made with a switch in the 1.1.2 code that let the sender write *año* and *Größe*. The sync, the values, a boot recovery and the way back all hold. But when that device ticks off a repeating task, it makes the next one without the property, says so only in its log, and the task without it syncs to every device. It also never records the changes to such a property in its history. The brief asked to stop where data could be lost, so the maintainer decides.
