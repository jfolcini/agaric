# Session 4883 — Batch chunk sizes as literals

Follow-up to session 4878 (#7524), which said module `const`s escape cargo-mutants. That was wrong: cargo-mutants 27 mutates a `const` initializer, and the confirming run on main (run 50799796750) left `replace / with %` alive on `TEXT_CHUNK`, `POSITION_CHUNK` and `REPLICATED_REF_CHUNK` in `agaric-engine/src/reverse/batch.rs`. A smaller chunk only issues more statements with the same rows, so no test can see it, including one that drives several chunks.

The chunk sizes are now literals, and a `const` assert checks each one against `MAX_SQL_PARAMS` and `SQLITE_MAX_COMPOUND_SELECT`. cargo-mutants mutates neither a literal nor a macro's arguments (`cargo mutants --list` shows nothing on those lines). Setting `TEXT_CHUNK` to 143 fails to compile on the assert (checked with `node scripts/falsify.mjs`).

Ran: `cargo nextest run -p agaric-engine -E 'test(/reverse|batch|chunk/)'`, clippy on agaric-engine.
