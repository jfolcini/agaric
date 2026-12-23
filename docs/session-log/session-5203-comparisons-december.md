# Session 5203 — The Logseq and Obsidian comparisons, read again for December

The four comparison pages had last been revised before most of December's features merged, and `node scripts/comparison-scorecard.mjs --check` failed on the Logseq matrix. The aim was that every line about Agaric is what `main` does, and that neither other project could call a line about its product wrong.

Every row was read again: the Agaric cells against the code and the feature docs, the others against their help, changelogs, release notes and, for Logseq, the source at tag 2.0.4. Obsidian was at 1.16.2 and Logseq at 2.0.4. No app was run.

**A status changed only with a fact.** Obsidian: merging and extracting notes went from Gap to Partial (*Move to page…*). Logseq: underline, callouts, backlink filters, recurrence, long-block indexing, encryption at rest and desktop platforms changed, most of them because Logseq does something the old page had missed, two because the page undersold Agaric.

**The points.** Logseq 2.0 gained one point each in search, sync, data integrity and mobile, and the file version one in search. Agaric's stayed: what it gained this month falls in categories where it was ahead already or where what holds it back is unchanged. The two are now level, and the page says so.

**Traps.** Absence is weak evidence: where a source was only silent, the cell says so or makes no claim. The release assets and the source answered several things the Logseq docs do not (the Android APK, the find in the page, property history). Logseq's `db-version.md` lags its roadmap and its source: encryption can be turned off per graph, and Android is in alpha testing, neither of which it says. The scorecard reads a status by its first word, so "Partial vs 2.0; better vs OG" counts as behind.

The summary pages were kept to the length they had. `README.md` was left to the session that works on its pictures.

An independent review checked a sample of the claims, every changed status and point included. Its eight findings, all wording, were confirmed at source and fixed; no status or point moved.

**Ran:** `node scripts/comparison-scorecard.mjs --check` (stale before, passes after `--write`) and the pre-commit hooks on the changed files. Markdown only, so no test suite.
