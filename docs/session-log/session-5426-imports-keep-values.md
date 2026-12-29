# Session 5426 — imports keep every value (#8016)

Eight faults of the UX review where a value, a date, a letter or a name was lost on the way in, or where nobody was told. Each was shown red first.

- **Front matter that no property takes is text.** `ParseOutput::frontmatter_text` holds the lines the parser cannot read, `apply_frontmatter_properties` adds the values their property refuses, and `keep_text_at_top` writes them all as one first block. A `[[` in them is escaped, so no page is made for a value nobody could store. An adopted folder's file does not hold that block, so `seed_line_ids` gives its id to the front matter line it came from, and `splice` leaves the block out while that front matter stands; without that a write replaced the file's own lines, or wrote the line a second time in the body. A property changed in Agaric, or the block itself, rewrites the file's front matter, and the kept line moves to its body, where the page has it. A file with a heading that repeats its name holds as many blocks as the page with its kept line, so the line is looked for before the blocks are counted.
- **Spaces in a property name become hyphens,** in front matter and in every field that names a property. The rule itself (`^[A-Za-z0-9_-]{1,64}$`) is as it was: the maintainer approved only this step. A name with spaces counts as front matter only where every line is read and nothing is dropped (`foreign_front_matter_fence`), since `Note to self: …` between two rules is a sentence; a paste, which drops front matter, does not take it.
- **A name spelled anew is the property it names:** `Due Date` is `due_date` in the fields that add or rename a property (`foldPropertyKey`), not a twin beside it. A block's rename onto a property it already has is refused: it replaced that value without a word.
- **Options compare ignoring case** on import (`Done` is `done`); no Notion word is mapped to a state.
- **Notion:** a value that is wholly one date becomes that day, and a new key whose value was a date is declared a date before the note is imported (`dateKeyDeclarer`). A column's name may hold any sign but a colon, and every line of the block must still match, so prose is not taken for properties.
- **Logseq:** a link by `alias::` is written `[[Title|alias]]`; a link to a day without a journal file is matched against the graph's own title format over the days of the year it names.
- **Encoding:** a note that is not UTF-8 is read as Windows-1252, unless it holds any valid multi-byte letter: then only some bytes are broken and the old reading stands. Both warn with the file's name.
- **A paused mirror says so.** `mirror:paused` carries a `Pause`, not the English reason, so the notice is in the app's language; the card keeps the whole reason. A pause at the start of the app is told once, perhaps before the window listens, so the hook asks for the status once it does (`MirrorStatus::folder_missing`).

## Checks

- Each fault was shown red before its fix; the notice, the card, the option's case, the adopted file's pairing and the logged refusal of a date key by breaking the code after it.
- `cargo nextest run --workspace`, `just test-fe-related --range origin/main...HEAD` (every test file), `just clippy`, `npm run typecheck`.
- `node scripts/run-mutation.mjs inline-property-parse vault-import import-runner adopt-folder`: the survivors left are the accepted ones.
- On the mock and on the real commands: the import, mirror and property specs. The whole lanes are CI's.
