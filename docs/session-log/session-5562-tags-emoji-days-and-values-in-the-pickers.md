# Session 5562 — The pickers find more by what you type

Fifth of five PRs for #8044, the second half of its heading "Slash menu and pickers".

`#` and `@` start with the tags used most and draw 50 at most. An emoji is found by every name GitHub and Slack give it and by the start of its keywords, no longer by letters scattered in them; `:x:` converts, and `:30` opens nothing. `[[nov 20` offers last November's page too when it exists. `::` at the start of a line offers *Create* for a new name, finds the properties that are only defined, and a property with fixed choices offers them in a list once its key is in, in both modes. Block references have an icon of their own. A sign that opens a list at the start of a heading, quote or list item keeps the letters after it in order.

Decisions and traps:

- The letters after such a sign went before it, on `main` too: ProseMirror leaves the caret behind the mark that wraps the typed sign, and after a marker that is no text Chrome inserts at the mark's start. The renderer puts the caret into the mark's text (`onBeforeStart`).
- The emoji data comes from emojibase, which already holds emoji of a Unicode version no font draws: the generator leaves those out by `NEWEST_DRAWN`.
- The value list opens only once the space's definitions are loaded, because the editor asks without waiting. Searching the keys loads them.
- `PropertyPicker` registers its value list after its key list: on a picked key the first closes before the second opens, and the closing one resets what the editor announces.
- A picker's plugin key must be in `pickerKeys` (`page-keys.ts`), or its Escape and arrows go to the page.
- Not done: the letter case and the hints of the menus' labels (E9-23, E9-24, E9-27), which the issue ties to #6902.
