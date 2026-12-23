# Session 4981 — a search field in Settings

First of the five PRs of #7604. Settings has a search field over its sections; a result opens the section, scrolls to the row and tints it for two seconds. A desktop section has its name as a heading, and a phone section's arrow and name moved into the top bar.

- `src/lib/settings-index.ts` is a static list. `SettingsView.search-index.test.tsx` renders every real section on the mock's `dispatch` and compares its `SettingRow` labels with the list both ways, so a new row fails until it is listed.
- Typed words match the beginning of a word, never its middle: German "hell" (light) would otherwise put "Schnellerfassung" before the theme. German compounds are reached through the everyday words instead ("Größe" for "Textgröße").
- The keywords are translation keys, written per language as what a person would type, not translated word by word.
- A row can be late (the Data tab is lazy, some rows wait for a command), so the landing watches the panel's size for up to five seconds and holds the focus on the section's title meanwhile.
- cmdk's list with no option in it fails axe (`aria-required-children`), so "No setting called …" stands outside the list as a status.
- `HeaderBar` / `HeaderBarSlot` were agreed with the session that builds #7609, whose page header goes into the same slot. While the slot holds something, the bar hides everything before it: the menu button, and in a narrow mouse window the history arrows.

Shown red with `just falsify <file> <old> <new> -- npx vitest run <test>`:

- `settings-index.ts`: `startsWith` → `includes`, `every` → `some` over the typed words, no early return for text without a word, the named results after the others, a result listed twice, and a row left out of or added to the list (`SettingsView.search-index.test.tsx`).
- `SettingsSearch.tsx`: the hidden-section and the desktop-only filter, the emptied field, the section line under a section's own result, the sections shown beside the results, the "nothing found" line, `aria-expanded`, and the trim.
- `useLandOnSetting.ts`: each of the title's focus, the direct call beside the observer, the one-time focus, the timer handed over from the wait to the tint, the centred scroll, the tint's removal, the five seconds, and the cleanup.
- `ViewHeaderOutlet.tsx`: the portal, and the inline render without a provider.

Two mutants showed code that did nothing, which went: `preventScroll` after the scroll, and a separate case for a result that is a section.

The palette was the page's first `[cmdk-input]` for the e2e specs; on Settings it no longer is, so the specs that open it from there look in its dialog.

The independent review had three findings, all fixed:

- The word split left out `\p{M}`, which only the manual-stage hook `unanchored-content-regex` sees, so a local commit passes and CI's `lint` fails.
- Everyday words such as "Dunkelmodus", "Schriftart", "Update" and "restore" found nothing. The words were added; the matching rule stays.
- The rail stays pinned under its results, so a list longer than the window could not be scrolled to its end. On a desktop the list scrolls by itself.
