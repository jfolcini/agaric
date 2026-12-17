# Session 4864 — second pass on issue-number pointers in Rust comments (#7457)

Comment-only pass over every Rust crate, tests and benches included. The first pass removed bare pointers; this one removes the shapes it missed: qualified lead-in labels ("#N item 1 —", "#N D2:"), parentheticals that hold an issue number beside other words ("(`fn`, #N)", "(#N, …"), trailing "#N." and "'s #N".

Doc comments that specta or an insta snapshot exports were left as they are, so `bindings.ts` and the snapshots do not change. Markers that guards read (`// dynamic-sql:`, `// allow-raw-tx:`) keep their place and spelling. Every changed line was a comment line before and after; `cargo fmt --check`, `typos` and the dynamic-sql and raw-tx guards ran clean.
