# Session 4858 — agaric-sync comment-rot sweep, slice 3 (#7457)

Comment-only pass over the rest of `agaric-sync`: the sync daemon (`server.rs`, `lan_interface.rs`, `discovery.rs`, the Android blocks), the protocol (`loro_sync.rs`, `session_state_machine.rs`, `operations.rs`, `types.rs`, the metrics modules), the scheduler, transport, mDNS, pairing and the small files. No code, test logic or string literals changed.

What went in: issue numbers used as names ("#855's proof", "#3853 reproduces", "the #3502 fix") now name the thing (the passphrase proof, the wrong-interface bind, the first-pair dial); "used to / the old code / pre-#N / since #N" narration is either present tense or a conditional saying what the other choice would do; review labels and plan references are gone.

Not done here: the large test modules (`sync_daemon/tests.rs`, `loro_sync_tests.rs`, `sync_protocol/tests.rs`, `sync_files_tests.rs`) only had the automated label and parenthetical pass; their narrative history comments are the next slice.

Traps: doc comments on specta-exported types (`pairing.rs`, `sync_events.rs`, `loro_sync_quarantine.rs`, `recovery/mod.rs`) feed `bindings.ts` and were left alone; only `//` lines changed there. An automatic rewrap dropped the two-space continuation indent of three list items and clippy's `doc_lazy_continuation` caught it. `cargo clippy -p agaric-sync --all-targets --features test-util -- -D warnings`, `cargo fmt --all --check` and `cargo doc -p agaric-sync --no-deps` with the CI rustdoc denies ran clean, and the diff was checked to touch only comment and blank lines.
