# Session 5440 — split the files parallel work keeps meeting in

The maintainer asked for a heat map of the git history and then for the splits it suggested. The files here are the ones that most often changed on `main` while another PR that edits them was open. This PR moves text between files and changes no wording, key, style or test.

- **Views and UX docs:** `docs/features/views.md` is one page per view, with tabs, Focus mode, the side pane, the recent pages strip and Back and Forward in `moving-around.md`. `docs/UX.md` keeps the Quickstart, the checklist and the pitfalls, and the topics are in `docs/ux/`. It also keeps a *Touch & responsive* heading, because the root `AGENTS.md` links to that anchor.
- **Interface text:** `common`, `pages` and `references` in `src/lib/i18n/` are split by key family, in English and the four translations.
- **Stylesheet:** `src/index.css` imports `src/styles/*.css`, cut along its banner comments with the order kept. Tests that read it as text use `readAppCss`.
- **Bridge specs:** the `REAL_BACKEND_SPECS` array is gone. A spec whose first line is `// @real-backend` runs on the bridge. Adding one used to edit `playwright.config.ts`, which made that PR run every Playwright lane whole; now it is a change to the spec alone.
- **e2e helpers:** `e2e/helpers.ts` re-exports `e2e/helpers/*.ts`, one file per area, so no spec's import changes.

Traps:

- The scan that finds the marked specs sits in `playwright.config.ts` because `classify-changes.sh` runs no Playwright lane for a file under `scripts/`, so a mistake in a helper there would have merged untested.
- The screenshot step in `_validate.yml` matches `src/index.css` by path, so it needed `src/styles/` too.

Checked against `main`: the merged catalogs hold the same keys and values in all five languages; the built CSS is byte-identical; `playwright test --list` gives the same tests on the mock and on the bridge, and `playwright-shard.mjs` deals the same shards. `e2e/helpers.ts` exports the same names. Run: typecheck, 12 mock specs that between them use every helper file, oxlint, every pre-commit hook, `e2e-related.test.mjs`, and the vitest files for the catalogs, the stylesheet and the lane scripts. The full suites were left to CI.
