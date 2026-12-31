# Session 5638: Rust 1.101.0

The Rust toolchain moves from 1.100.1 to 1.101.0, seven days after its release (24 December, 14:02:45Z).

- `node scripts/pins.mjs bump rust 1.101.0 --allow-young`, run half an hour before the seven days were over so that the tests could start, changed `rust-toolchain.toml` and the channel manifest's sha256 in `pins.txt`; `scripts/pins.sh verify-rust 1.101.0` accepted the installed components.
- clippy 1.101 found one line: a borrow in `mirror/splice.rs` that the call does not need (`needless_borrows_for_generic_args`).
- rustdoc 1.101 resolves the links in a module's own `//!` text from inside that module, also when its `mod` line has a `///` text of its own; 1.100 resolved both from the parent. Six links pointed nowhere that way and now start with `super::` or `crate::`; about fifty named a full path that the label alone finds, and lost it (`redundant_explicit_links`). The warnings carry the line of the `mod` item, not of the link.
- `rust-version` in the crates stays at 1.98: it does not follow this pin (`src-tauri/Cargo.toml` says why).
