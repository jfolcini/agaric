# Session 4857 — agaric-engine comment-rot sweep, last slice (#7457)

Comment-only pass over the two engine files sessions 4850 and 4854 left because #7498 was still changing them: `apply/kernel.rs` past `apply_op_tx`, and `materializer/retry_queue.rs` from the sweep gates on, tests included. Also the one present-tense fix on `sync_files.rs` logged on #7338 from #7503's review. No code, test logic or string literals changed.

What went in: review labels ("Issue #378 —", "#3294 (slot key, …):", "#4402 (…):", "#2212 (a):"), "the old …" and "WITHOUT the fix" narration, and the kernel header's crate-split history are gone. Test docs that explained a regression by what the old code did now say what the wrong ordering or the wrong lease would do, which is what makes the test fail.

Traps: the `// dynamic-sql:` marker must stay on one line; an automatic rewrap split it once and was reverted. `cargo clippy -p agaric-engine --all-targets --features test-util -- -D warnings`, `cargo fmt --all --check` and `cargo doc -p agaric-engine -p agaric-sync --no-deps` with the CI rustdoc denies ran clean, and the diff was checked to touch only comment and blank lines.
