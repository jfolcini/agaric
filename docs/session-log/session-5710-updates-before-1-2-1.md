# Session 5710 — Seven updates, and the week test meets a gliding list

Seven green and approved Dependabot updates in one pull request: i18next and react-i18next, TanStack Query, KaTeX, and the five bundled fonts at 6.0.0. One by one, the fonts conflict with each other in `package.json`, and each would cost a run on `main`.

- The font packages carry the same font versions, with the same line heights and no character lost. Widths are the same too, except in Literata, where some letters (A, N, T, W, Greek capitals) change by at most 0.004 em.
- Accents stored as their own characters are drawn slightly apart, as before. Later 6.0.x versions draw them right; they are too young to take today.
- `main`'s run on the merge of #8363 (53252454132) and this pull request's first runs ended in a startup failure before any job. The repository's settings had changed to allow only GitHub's own and verified actions; `Swatinem/rust-cache` and `taiki-e/install-action` are neither. GitHub shows that reason only on the run's web page, and it cannot run such a run again. The actions we use are on the allowed list now, those of the store workflows included.
- `e2e/journal-week-opens.spec.ts` "Week opens on today…" failed by chance, on `main` too. It turned the wheel once, by 2,000 px, while the list was still gliding to Friday. Between two frames of the glide, the list can stop some 40 px below the top. The test turns the wheel until the list is at its top. A hand turns it in many small steps, so the app stays as it is.
