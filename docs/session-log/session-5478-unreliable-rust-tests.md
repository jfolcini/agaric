# Session 5478 — Rust tests that failed on a busy machine or a rare draw

The maintainer asked for every unreliable test to be fixed. CI's red runs held no Rust test, so the suite was run again and again: with more threads than cores, beside a busy processor, in the time zones of Chatham, St. John's and Kolkata, and across midnight. The tests were also read for limits in real time and for counts read once. The app was not at fault in any of them.

**Seen failing:**

| Test | How often | Why |
|---|---|---|
| The Markdown round trips over drawn pages (`markdown_document_tests`, `markdown_source_tests`) | once in the FULLRUNS full runs | The generator could draw an unescaped `^^`…`^^`. A read turns Logseq's pair into `==`, and no writer stores one, so the page drawn cannot exist. |
| `a_fresh_device_pulls_a_vault_several_op_batches_long_5739` | in the first full run with 10 threads on 4 cores | It pulled 6 MB of text in a debug build, and the session's own limit ended the pull. It now lowers the size of a batch instead. |
| `three_devices_lose_nothing_in_everyday_use`, `any_history_across_the_conversion_ends_in_one_vault_7901`, `a_loro_payload_of_any_size_arrives_as_sent` | in the same run | They passed nextest's 60 s limit. Most of their time is in Loro, QUIC and JSON code compiled without optimisation, so the crates that hold it are now optimised in the dev profile, as SQLite is. |

**Limits in real time, found by reading.** None was seen failing; each passed only while the machine was quick enough. They now wait for the event itself, or run on tokio's paused clock:

- The sync debounce, the pace at which a dead endpoint is bound again, and the shutdown of one and two daemons.
- The link-metadata single flight, the MCP disconnect signals and grace period, and the length limit of the log command, which timed a call where it now reads what was logged.
- The materializer's barrier, shutdown, retry and debounce tests, and the cancellation and writer-lock tests of the store.
- Partitioned search: the guard against a query per match was a limit of 750 ms. It now compares the statements run for 2 matches and for 300.
- The recurrence tests slept 50 ms after each flush. The flush is enough.

**The grace period and rmcp.** rmcp has a grace period of its own, so a reply that arrives after a disconnect does not show ours: the test passed with ours halved. It now also asserts that the connection is still served one millisecond before the period ends.

Every changed test was shown red once on a planted fault, and passed 60 of 60 with the processor busy.
