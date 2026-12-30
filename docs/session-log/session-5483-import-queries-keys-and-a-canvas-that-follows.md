# Session 5483 — Import, query groups, key names and a canvas that follows the text

Third part of the sweep over what the reviews of the merges of 28 to 30 December 2026 left open: the
notes on #8018, #8028, #8061, #8064, #8067, #8072 to #8075, #8078, #8079, #8087 and #8089.

- **Import (#8078).** A file merged into a page keeps as text each value its property refuses, where
  it failed the file, and the property keeps the value it held. Such text is not in the file, so the
  block that holds it is found by its content, and the same file imported again pairs with the same
  blocks. A folder's note that merges names the pick's notes in its property values as a new page
  does, the later ones too: read apart, the second import of a folder took the reference away. A
  reserved front matter key and a Notion property without a name Agaric can use are text too, with a
  warning. A file with a UTF-16 mark is read. A folder adopted as the mirror's leaves a file that is
  not UTF-8 alone. A page's own priority, dates and state are not in its source, so importing a file
  that names one again still writes it once more, with the same value.
- **Mirror (#8078).** Its pause is a `Pause` the frontend words, in every language, where the backend
  sent an English sentence. The hook asks for what is held once it listens, as it did for a pause.
- **Query groups (#8074).** A creation and an edit are instants, so their day is the device's: SQLite's
  `localtime`, which reads `TZ`, and which a test in one zone cannot show. The Rust tests also ran
  with `TZ=Pacific/Chatham`. A week starts on the day the user's weeks do, which the frontend sends.
  Dates in tables and headings are written as elsewhere in the app.
- **Keys and windows (#8079).** `openWindowCount` tells the listeners of the page that a window is
  over it. The menus' own copies of the arrow keys are gone: `moveMenuFocus` finds `menuitem` rows
  too. It starts at the event's target, so a unit test fires the key on the focused row, not on the
  menu. The *Format* menu takes the focus only from a button: taken from the text it would drop a
  mark set for what is typed next.
- **Canvas (#8064, #8028).** The camera follows a card, or the caret in a tall one, as its text is
  measured, and refits once when the first measure shows text past the cards' rects. A canvas opened
  from the palette takes the focus from the dialog on its way out.
- **Key names (#8087).** `key-names.ts` turns the names in the catalog into the ones printed on a
  keyboard of the app's language and back; stored bindings stay as they were. The texts that name a
  key say the same name.
- **The rest.** Tags are no page in the summary of results (#8075); late tasks stand under *Overdue*
  at once (#8067); a diagram prints in light colours (#8061); `Ctrl+J/K/N/P` go by the key's letter in
  the palette (#8073); the *New* row stays in view on a phone (#8072); undoing a page's delete names
  it (#8089); the block's drawer names every property as the page's Properties do (#8018).

Left out: a Notion page whose first column is empty and has no space after its colon, which no export
seen writes and which reads like a heading (`Ingredients:`); the mock's missing query groups, which
the bridge specs cover.

Traps: `page.pdf()` in Playwright fires `beforeprint` by itself. In a vitest file that resets its
modules, `useTranslation` follows the newest i18n instance, so a test that switches the language runs
before those.
The groups on screen while the next grouping is read are still those of the last one, so a heading
is worded by the grouping its groups came with (`groupedBy`), not by the one asked for: a week's key
read as a month threw. Only the real backend shows it, the mock has no groups. East of UTC a day's
first second tells its date from the UTC one, its last does not.

Ran: vitest on what the branch touches, nextest with `TZ=Pacific/Chatham` on queries, imports, the
mirror and conformance, clippy, the related Playwright specs on the mock and on the real commands,
each new or changed one twenty times on a busy machine, and Stryker on the changed lines of its four
modules. Each fix with a test was taken out once and the test seen red.
