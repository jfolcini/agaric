# Session 5281 — Playwright 1.66.1 with its Chromium

Dependabot's #7880 (`@playwright/test` 1.66.0 to 1.66.1) could not pass: `install-chromium.sh` checks the browser Playwright asks for against `pins.txt`, which Dependabot cannot edit. This is the same bump with `chromium` and `chromium-headless-shell` moved in the same commit.

- The patch release is only browser updates, but its Chromium goes from 160 to 161. The six builds are from 15 December and the npm packages from 17 December, all past the 7-day wait.
- The sha256s come from `just pin-bump` and match a second download of each file.
- Nothing else names the version; the numbers in `pins.test.mjs` are fixture data.
- Ran on Chromium 161: `pins.test.mjs` and every mock spec that measures boxes, computed style or scroll sizes, or takes a screenshot. The other specs and the bridge lane are left to CI.
