# Session 5222 — The comparisons' last pass, and five places where the docs and the app disagreed

After session 5203 several changes landed that the comparison pages name. This brings the pages up to them and settles what that session found wrong elsewhere.

**The comparisons.** Tag chips on a block's row (#7797), what is kept when another device deletes a page for good (#7802), journal dates in filters (#7808), template tasks out of the Agenda (#7803), agents that read a page by its title and link what they cite (#7799), and the four looks (#7791). The looks are written as they are once #7806 is merged, so this merges after it. No status and no point changed: each refines a row whose status rests on something else. Both agent rows link the guide.

**The docs against the code**

- `/template` adds its blocks after the current block's siblings, and has since the commit that added it; `pickers-and-slash.md` said "under the current block".
- *Turn into* stops at the third heading level; `/h1` to `/h6` and the shortcuts have all six.
- The Android folder pick has never been tried on a phone (#6513), which `import-export.md` now says.
- `release.yml` still said SignPath was declined. It was, twice; the application of #7424 came later and is pending.
- `.webm` is judged by whoever names its type. A dropped, pasted or `/attach`ed file carries the browser's `video/webm` and is refused; an import and an agent's `attach_file` go by the extension and take it as audio. In Chromium a `.webm` clip given to an `<audio>` element loads and plays, with no picture.

**Ran:** the pre-commit hooks, `doc-vs-code-paths`, `node scripts/comparison-scorecard.mjs --check`. Only docs and comments changed, so no test suite.
