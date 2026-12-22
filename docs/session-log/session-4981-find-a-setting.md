# Session 4981 — a search field in Settings

First of the five PRs of #7604. Settings has a search field over its sections; a result opens the section, scrolls to the row and tints it for two seconds. A desktop section has its name as a heading, and a phone section's arrow and name moved into the top bar.

- `src/lib/settings-index.ts` is a static list. `SettingsView.search-index.test.tsx` renders every real section on the mock's `dispatch` and compares its `SettingRow` labels with the list both ways, so a new row fails until it is listed.
- Typed words match the beginning of a word, never its middle: German "hell" (light) would otherwise put "Schnellerfassung" before the theme. German compounds are reached through the everyday words instead ("Größe" for "Textgröße").
- The keywords are translation keys, written per language as what a person would type, not translated word by word.
- A row can be late (the Data tab is lazy, some rows wait for a command), so the landing watches the panel's size for up to five seconds and holds the focus on the section's title meanwhile.
- cmdk's list with no option in it fails axe (`aria-required-children`), so "No setting called …" stands outside the list as a status.
- `HeaderBar` / `HeaderBarSlot` were agreed with the session that builds #7609, whose page header goes into the same slot. While the slot holds something, the bar hides everything before it: the menu button, and in a narrow mouse window the history arrows.
