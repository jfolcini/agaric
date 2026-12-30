# Session 5584 — 1.2.0 handles property names beyond a to z

Asked: step 1 of the maintainer's two steps for names such as `Größe`. A property that comes to a 1.2.0 device from a later release works there; making one stays refused until every device can handle it.

## What failed on 1.1.2, and works now

- The history: `validate_set_property` ran on a peer's record too, and a record it refuses is dropped for good. It takes any alphabet now, so the two rules are apart: `is_valid_property_key` is what a space can have, `is_plain_property_key` what can be made.
- The next occurrence, set, clear, undo, redo and Duplicate all write through `set_property_value_in_tx`, which asks whether the space has the name (`refuse_new_property_name`).
- Edit as Markdown, the mirror, a paste and an import: the reader takes the space's names (`PropertyNames`) and reads a line under another one as text.

## Decisions

- **"The space has the name"** is a definition there or a value on any of its blocks, the Trash included. A definition alone does not work as the rule: a property needs none, and most arrive with none.
- **Unicode forms**: a name typed, read or given in the other form means the one the space has; a new name is to be stored in NFC when step 2 allows one. A space that received both forms keeps two properties: joining them would write on one device what another does not know of. Queries compare exactly.
- **Case and `-`/`_`** are not folded beyond ASCII. Step 2 decides, before anyone can make two that differ so.
- **An own export into a space without the name** stays text. Nothing in a file proves that the app wrote it.
- The writer puts a `\` only before text whose name the space has. Otherwise each block with a line such as `Hinweis:: siehe unten` would change in every mirror file at the update. The reader takes such a `\` off in any space, so a file read after the name went away does not gain one.

## Traps

- `PageBuffer` carries the names, because the toolbar of Edit as Markdown rewrites a block: without them it wrote the property's line back as text.
- `rename_property_key` and a definition's create ask for the name themselves; they do not pass the gate of a value.
- An agent's change event has to name the key as the space spells it. The test for the other Unicode form found the batch tool sending the agent's spelling.
- `formatPropertyName` made `GrößE` of `größe`: `\b\w` sees a word's end at each letter beyond ASCII.

- The save of a block left in the outliner writes its text without the property lines before it asks for the space's names. A line under a name beyond a to z stays in that first write: with no such name in the space, a newer save would have lost it.
- The mirror reads the last written file and the edited one with the names of now. A name that arrives makes every line under it in the space's files need its `\`, so `Mirror::names_changed` asks for a full pass.
- One save can take a name's last value off one block and put it on another. What a Markdown reader read with the space's names is written without asking again (`set_known_property_in_tx`).

## Reds

`spaces::names_beyond_a_z_tests` is the sync test. On `main` each of its tests fails, first at the refused record; with the harness dropping refused records as a session does, each fails at its own assertion.
