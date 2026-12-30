# The vault of 1.1.0

1.1.0 is the last release that kept a Loro document for each space. Head
converts such a vault to one document at its first start (#7901) and deletes
the documents of the spaces at a later one (#7967). These files are that
release's own, for `src-tauri/src/upgrade_vault_tests.rs`; no generator writes
them again.

| Path | What |
|---|---|
| `notes.db.gz`, `device-id`, `attachments/` | The vault `scripts/gen-release-vault.sh` wrote at 1.1.0, as `../release-vault/README.md` describes one. |
| `late/` | The same vault on two paired devices, each killed with work it had not saved or synced. `peer.db.gz` has no saved snapshot, only `loro_doc_delta` rows. |
| `converted-by-1.1.1/notes.db.gz` | `notes.db.gz` after 1.1.1 started it once and closed it: one document, and those of the spaces beside it. |

## How `converted-by-1.1.1/` was made

In a worktree of the tag `1.1.1`, with `notes.db` unpacked into a folder beside
`device-id` and `attachments/`:

```rust
// src-tauri/examples/open_vault.rs
fn main() {
    let dir = std::path::PathBuf::from(std::env::args().nth(1).expect("usage: <app data dir>"));
    let app = agaric_lib::headless::HeadlessApp::boot(&dir).expect("the release starts the vault");
    app.shutdown();
}
```

```bash
SQLX_OFFLINE=true cargo run --example open_vault --features test-util -- <folder>
```

`HeadlessApp::boot` is the release's own start on a mock window system, and
`shutdown` what it runs when the app closes. The write-ahead log was then folded
into the file (`PRAGMA wal_checkpoint(TRUNCATE)`) and the file gzipped with
`gzip -9 -n`.
