# Session 5501 — zbus 5.19.2 and zvariant 5.15.2, past two new advisories

`cargo deny check advisories` began to fail on `main` on 30 December, on two advisories of the day before: RUSTSEC-2026-0740 (zbus, one message can end a program's D-Bus connection or use up its memory) and RUSTSEC-2026-0741 (zvariant, untrusted data can use up memory or cause a panic). The lint job blocks on it for every run on `main` and for every pull request that changes a dependency manifest.

- `zbus` and `zbus_macros` go to 5.19.2, `zvariant` to 5.15.2 and `zvariant_utils` to 4.2.1, in the app's lock file and the fuzz crate's. This replaces #8003 and #8004, which stop at 5.19.1.
- All four versions are a day old. The wait of seven days is for updates that can wait, so the commit names them in `Allow-Young` trailers.
- Cargo also re-resolved the `windows-sys`, `getrandom` and `syn` edges of other crates. Those stay as `main` had them.
- The waiver for RUSTSEC-2026-0724 goes: zbus 5.19.1 fixed it on the 5 line as well.

`cargo deny check` passes, where on `main` it fails on exactly the two advisories above.
