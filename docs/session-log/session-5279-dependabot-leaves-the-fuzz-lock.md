# Session 5279 — Dependabot leaves the fuzz lock file to us

- #7872 brought `src-tauri/fuzz/Cargo.lock` to the app's versions, three `loro` crates aside, and held `notify-rust` at 4.18.2. Dependabot proposed both changes again within the hour (#7876, #7877) and would have every week.
- **The fuzz entry takes security fixes only** (`open-pull-requests-limit: 0`). Deleting it was the other way: GitHub's docs do not say what an entry's absence does to security updates, and the entry is what keeps them to the lock file. That lock has had alerts of its own: four for `rustls` on 28 October, none of them on the app's lock.
- **`notify-rust` 4.19 and up is ignored** until `tauri-plugin-notification`, `-opener` and `-single-instance` take zbus 6. On 25 December their newest releases, the 3.0 alphas included, ask for zbus 5.
- An ignored version holds back security updates too: an advisory for `notify-rust` fixed only in 4.19 or later raises an alert but no pull request.
