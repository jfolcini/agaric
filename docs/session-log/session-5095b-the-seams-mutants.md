# Session 5095b — The seam's mutants

Second PR for #7587: the mutation run over the code that keeps SQL and the Loro documents equal, except `registry.rs`, `loro_apply.rs` and `loro_sync.rs`, which #7586 was changing until today and which follow in a third.

## The run

`cargo mutants` over the whole seam is about 1,650 mutants, each with its own build. The survivors were found another way first: every mutant compiled into one build behind a switch, a trace of which tests reach each one, and then each mutant run against only those tests. `cargo mutants` itself then ran on every survivor and on a sample of the killed ones. It agreed on all 27 sampled kills and on every survivor. The mutants the switch could not place were the exception that made the second run worth its time: seven do not compile, and one, `reproject_block_deleted_at_from_engine` forgetting which blocks came back, was a real survivor and has its assertion now.

## What the survivors showed

- **Deleted, because nothing reads the result.** `clear_deltas` had one caller and is now its one statement. The `String` arm of `non_empty_roots` matched a root the engine never makes. `snapshot.rs` had its own copy of `now_ms`. The two restore fan-outs in `materializer/handlers/apply.rs` differed only in their log text and are one function, `dispatch_restored`. The sync inbox's replay summary was a condition over counters only its own log line read; each space now logs its own line.
- **Tests that could not see the change.** The oracle's report of a drifted tag name, a tag's space and a blob's path had no test, nor had what it accepts for a value left under another type or a list of references. A page rename and a tag merge did not check that the views reload. A tag renamed, held or named while its merge ran did not have to survive it.
- **Paths no test took.** A panic between an op and its commit rewinds the engine. A snapshot of a newer build asks for a newer version. A deleted and restored page rejoins the search text of the blocks that mention it. Boot replays a delete and a restore SQL already holds; that test found the bugs fixed in #7722.

What stays alive changes only a log line or a metric, or repeats work whose result is a set. Each is in `mutation-accepted.tsv` with its reason.

## The weekly lane

The files are in `examine_globs`, and the `agaric` package is back in the matrix for the oracle, the repairs and the recovery. The last weekly run (Actions run 50799796750) gives the engine 32 s of build and 17 s of tests per mutant. The scan filter now selects 959 tests instead of 342, which is about 30 s, so its 18 shards of at most 72 mutants take about 80 of their 90 minutes. `cargo mutants` here took about 80 s for an app mutant and 390 s for the baseline, so 12 shards of at most 53 mutants take about 80 of their 90 minutes each; the first weekly run gives the figure for CI. The cache saver is an `agaric` shard again, as the one package that depends on all the others.
