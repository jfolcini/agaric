# Session 5276 — crate updates wait seven days, transitive ones too

- Dependabot's #7870 locked five crate versions younger than 7 days (`generator`, `zbus`, `zbus_macros`, `zune-core`, `zune-jpeg`): its cooldown covers the versions it names, not the ones its lock update resolves to (it named `zune-core` 0.5.5 and locked 0.5.6), and it does not follow `global-min-publish-age`.
- **The updates of #7870, each at least 7 days old.** `notify-rust` stays at 4.18.2: 4.19 needs zbus 6 while the Tauri plugins keep zbus 5, so two copies would ship.
- **Trap:** each `cargo update -p` also moved the `windows-sys`, `syn` and `windows-registry` links of crates it did not update. Their old blocks were put back; `cargo metadata --locked` accepts the result.
- **`pins.mjs crates <base>`** in the `lint` job fails a pull request that locks a crate version younger than 7 days, by the publish date in the crates.io index. On #7870's lock file it names exactly those five. A commit trailer `Allow-Young: <crate> <version>` lets a security fix through.
