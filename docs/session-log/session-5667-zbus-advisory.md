# Session 5667 — an exception for RUSTSEC-2026-0752 (zbus)

The advisory of 31 December failed `cargo deny check` on every change to a Cargo manifest: the GNOME notification fix (#8259) could not be committed, and a release's version bump would have gone red.

Checked in the locked sources: in zbus 5.19.2 only `ObjectServer::at` and `ObjectServer::remove` take the write lock on the object tree. `ksni` 0.3.9 and `tauri-plugin-single-instance` 2.5.5 are the only crates in the lock file that serve objects. Both hand them to the connection builder, which adds them before it starts to answer calls, and neither calls `at` or `remove` later. `ksni` looks its menu up while it answers, but a read waits only for a writer.

The fixed 5.19.3 is under 7 days old. `unused-ignored-advisory` fails the check once it is in the lock file, so the exception goes with that bump.
