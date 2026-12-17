# Session 4802 — Advisories stop reddening main; Android smoke for wry/tao bumps

Items 16 and 17 of plan #7458, both approved by the maintainer.

- **Advisories on `main` pushes.** "Classify dependency changes" in `_validate.yml` forced `DEPS_CHANGED` true on every non-PR run, so a new upstream npm or RustSec advisory failed the required context on a push that changed no manifest. A branch push is now judged by its own `before..sha` range, the way `PROVENANCE_DEPS_CHANGED` already was; a new branch, a force-push, a tag, a schedule and an unresolvable diff still count as changed. A new advisory on an unchanged tree now surfaces in the weekly `full-suite-prek` leg. Checked by running the step's script against `main` ranges: a one-commit range with no manifest gives `DEPS_CHANGED=false`, a 30-commit range with manifest changes gives `true`. The `agaric-pr` pitfalls line about which runs an advisory reddens now says the same.
- **AGENTS.md.** A `wry` or `tao` bump now dispatches `android-launch-smoke.yml` on the branch before merging, in place of "CI never runs … launch the APK".
