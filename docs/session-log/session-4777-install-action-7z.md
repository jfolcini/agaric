# Session 4777 — install-action v2.90.19 falls back to 7z where Windows has no unzip

The 1.0.7 release run (48640762211) failed its Windows leg at `Install cargo-auditable`: `taiki-e/install-action` v2.90.12 downloaded and checked the `.zip`, then ran `unzip`, and the `windows-2025-vs2026` image `20261207.335` had none (`unzip: command not found`). 1.0.5's leg passed on image `20261129.326`. Upstream calls it intermittent (actions/runner-images#15504) and v2.90.19 works around it by extracting with `7z` on Windows when `unzip` is missing.

- **Bump:** every `taiki-e/install-action` pin, all of them on v2.90.12, moves to v2.90.19 (`b1bff72f9b577aab3eca17ec2d85fb5926c2c457`, from `git ls-remote` of the tag). It lands inside Dependabot's 7-day cooldown for actions, at the maintainer's call, because the release cannot ship a Windows build without it.
- **What else moved upstream:** `action.yml` is byte-identical between the two commits. `main.sh` differs only in the `7z` fallback, in its two `.zip` paths. The rest of v2.90.13 to v2.90.19 updates the `@latest` entries in the tool manifests, and every version `pins.txt` gives a tool installed this way (cargo-auditable, cargo-deny, cargo-machete, cargo-mutants, cargo-nextest, prek, typos-cli, zizmor, taplo-cli, shellcheck, shfmt) is still in the new manifests.

Not shown red: the failure needs a Windows runner image without `unzip`, and only the release workflow runs the Windows leg, from a tag. This PR's CI runs the Linux installs through the new pin. The Windows path is first exercised by the next release.

Ran: `prek run --files` over the four workflows (actionlint and zizmor included) passed. `grep` finds no copy of the old SHA or `v2.90.12` under `.github`, `docs` or `scripts`.
