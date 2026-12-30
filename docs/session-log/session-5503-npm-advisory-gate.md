# Session 5503 — an npm advisory no longer fails `main` for a Rust-only change

`lint` failed on `main` after #8107, which changes only Rust lock files. The npm audit step reported GHSA-p9q2-3w37-w9wr (minimatch, development only), published that night. The step's comment says that an npm advisory cannot fail a Cargo-only change; that held on a pull request, where the step is skipped, but not on `main`, where every lane runs and the step blocked as soon as any dependency file had changed.

- The npm audit step now blocks when an npm manifest or `.nsprc` changed, and on every run that is not a pull request or a branch push. A Rust-only push still shows its findings.
- `NSPRC_CHANGED` was only worked out for pull requests, so it was always true on a push. It now looks at the push's own range.

minimatch stays on 11.0.10 for now: the fixed 11.0.25 is from 25 December, inside the seven-day wait.
