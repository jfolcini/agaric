# Session 5478 — Rust tests that failed on a busy machine or a rare draw

The maintainer asked for every unreliable test to be fixed. CI's red runs held no Rust test, so the suite was run again and again: with more threads than cores, beside a busy processor, in the time zones of Chatham, St. John's and Kolkata, and with a faked clock that passes midnight during the run. The tests were also read for limits in real time and for counts read once. The app was not at fault in any of them.

**Seen failing:**

| Test | How often | Why |
|---|---|---|
| The Markdown round trips over drawn pages (`markdown_document_tests`, `markdown_source_tests`) | once in 9 full runs | The generator could draw an unescaped `^^`…`^^`. A read turns Logseq's pair into `==`, and no current writer stores one, so no page of today reads back like the one drawn. |
| `a_fresh_device_pulls_a_vault_several_op_batches_long_5739` | in the first full run with 10 threads on 4 cores | It pulled 6 MB of text in a debug build, and the session's own limit ended the pull. It now lowers the size of a batch instead. |
| Eight long properties, among them `three_devices_lose_nothing_in_everyday_use`, `nothing_written_on_pages_another_device_moves_is_lost_7775` and `any_history_across_the_conversion_ends_in_one_vault_7901` | in 4 of the full runs with 10 or more threads on 4 cores | They passed nextest's 60 or 120 s limit. Most of their time is in Loro, QUIC and JSON code compiled without optimisation, so the crates that hold it are now optimised in the dev profile, as SQLite is. That is not enough with four times as many threads as cores; the pull request for slow tests divides them. |
| `a_reset_stays_within_its_budget` | in all 3 full runs with 12 or more threads | It held the median of 15 resets to 300 ms, and other load moves the median. It now holds the fastest of the last 8 to 230 ms: on a quiet machine the fastest is 0.78 of the median or more, and the last ones show a reset that slows with each. |
| Tests that read today's date twice, such as `property_op_refreshes_one_block_equal_to_a_full_rebuild_5423` and `a_skipped_occurrence_brings_its_lines_too` | 2, 5 and 8 of them in the 3 runs across midnight | The day changed between the two reads. A nextest setup script now gives a run that starts in the last hour of the day a time zone where it is another hour. |

**Limits in real time, found by reading.** None was seen failing; each passed only while the machine was quick enough. They now wait for the event itself, or run on tokio's paused clock:

- The sync debounce, the pace at which a dead endpoint is bound again, and the shutdown of one and two daemons.
- The link-metadata single flight, the MCP disconnect signals and grace period, and the length limit of the log command, which timed a call where it now reads what was logged.
- The materializer's barrier, shutdown, retry and debounce tests, and the cancellation and writer-lock tests of the store.
- Partitioned search: the guard against a query per match was a limit of 750 ms. It now compares the statements run for 2 matches and for 300. `concurrent_pool_starvation_bound_500ms` is deleted: `concurrent_partitioned_searches_…`, on a pool of one connection, shows the same fault without a clock.
- The tests that a rebuild with nothing stale, and an MCP read, take no writer lock had 2 s. They need no limit: with the lock held outside the app's own queue, asking for it fails as busy.
- The recurrence tests slept 50 ms after each flush. The flush is enough.

**The grace period and rmcp.** rmcp has a grace period of its own, so a reply that arrives after a disconnect does not show ours: the test passed with ours halved. It now also asserts that the connection is still served one millisecond before the period ends.

**Shown red.** Each changed test was run once with a fault planted in the code it is for (`cargo nextest run --workspace -E 'test(<name>)'`), and passed 60 of 60 with the processor busy. Some of them:

| Test | Fault | Red |
|---|---|---|
| `a_fresh_device_pulls_…_5739` | the last of several batches is dropped | blocks are missing |
| `endpoints_that_stop_at_once_…_6526` | the pause is a tenth shorter | bound again too early |
| `disconnect_signal_grants_grace_period_…` | the grace period is halved | no longer served |
| `shutdown_cancels_in_flight_retry_attempt_665` | no abort when the guard drops | the attempt is never dropped |
| `local_lifecycle_rebuild_debounce_…` | the window runs from the first op | rebuilt too early |
| `reindex_block_links_waits_…` | a deferred `BEGIN` | ends early, as busy |
| `rebuild_…_takes_no_writer_lock_when_nothing_is_stale_6522`, all five | the lock is taken always | `PoolTimedOut`, the app's name for a busy lock |
| `id_addressed_reads_…_5402`, `journal_for_date_finds_…`, `list_spaces_answers_…_5402` | the read goes through the writer | refused, busy, pool closed |
| `partitioned_search_runs_no_statement_per_match` | a query per row | more statements for more matches |
| `concurrent_partitioned_searches_…` | a connection held while asking for another | the pool times out |
| `a_reset_stays_within_its_budget` | each reset 220 ms slower, or 40 ms slower than the one before | over the budget |
| the Markdown round trips | `^^` drawn again | red on the committed seed |
