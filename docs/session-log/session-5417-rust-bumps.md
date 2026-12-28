# Session 5417 — loro 1.21.2, tokio 1.55.0 and ten small Rust updates

Covers Dependabot's #7991, #7992 and #8001 in one lockfile change.

- #8001 locked cc 1.16.0, which is younger than the 7 days `pins.mjs crates` asks for. This takes 1.15.0, the version its title names.
- The reviewer held #7991 and #7992 back because their lockfiles move `cssparser-macros` and `data-encoding-macro-internal` to syn 3. Both crates accept it (`>=2, <4` and `>=1, <4` in the crates.io index), so the lockfiles were valid. `cargo update --precise` on today's `main` leaves the two alone.
- zbus 5.19.1 (#8003, #8004) stays out until it is 7 days old.

The Rust workspace suite passed with the new lockfile.
