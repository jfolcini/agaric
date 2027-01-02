# Session 5704 — specta 2.0

`specta`, `specta-typescript` and `tauri-specta` leave their release candidates for 2.0.0, 0.1.0 and 2.0.0.

- The exact `=` pins go. They were there because one release candidate could break the next; 2.0 is a stable line, `tauri-specta` asks for one exact `specta` itself, and the lockfile holds the versions.
- The crates' `rust-version` rises from 1.98 to 1.100, which specta 2.0 needs. The toolchain is newer already.
- Cargo's own resolve also moved a dozen unrelated edges to other `windows-sys` and `syn` versions. The lockfile keeps the old ones: only the six specta crates change.
- The maintainer waived the 7-day wait for these crates, so the commit carries one `Allow-Young` trailer for each.
- `just gen-bindings` writes the same `src/lib/bindings.ts` as before, byte for byte.
