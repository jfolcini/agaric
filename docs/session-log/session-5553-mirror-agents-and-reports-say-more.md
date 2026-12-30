# Session 5553 — The mirror, agents, exports and reports say what to do next

The second half of #8056: the Markdown mirror, *Open a folder of notes*, exports, Agent access, App health, the bug report and History.

- **Mirror.** Beside a space held for many changed files stands *Review…*, which asks as the *Read changes back* switch does. A paused mirror no longer claims that nothing changed outside. A refused folder is said in the user's language through three `ValidationCode`s, and that toast goes once a folder is taken. A status that cannot be read shows an error with *Retry* where the card used to vanish.
- **Agents.** An activity entry carries the id of the page its call was about, taken from the result, or read after the call from the ops it wrote (`ConnectedAgent::page_of_call`); a call that wrote to several pages names none, since *Undo* takes all of it back. The title is looked up in the app and stays out of the entry, so the feed's promise that a summary holds no text stands.
- **Export.** The toast names the file; on macOS, where the backend picks the folder, Downloads too.
- **History.** A list marker reads *Bullet list*, *Ordered list* or *No list*. The rows stay one per operation, since select and undo work on operations.
- **Update check.** *Last checked* keeps the time of the last check that got an answer.

The toast's own *Review* still opens Settings › Data and not the question: opening the question from there needs state no store holds.

Ran: the vitest files of what changed and `src/lib/i18n`; the Rust tests of `mirror`, `mcp` and `agaric-core`; the mirror, export, bug-report and activity specs on the mock and the bridge.
