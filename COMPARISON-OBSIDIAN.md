# Agaric and Obsidian

> **As of December 2026.** Agaric is described as it is on `main`, from its code and [docs/FEATURE-MAP.md](docs/FEATURE-MAP.md). Obsidian is described from its own help, site, changelog and roadmap ([Sources](#sources)); it was not installed or run. "Core" means Obsidian with its core plugins and nothing from the community directory. An Obsidian claim that could not be confirmed in those sources was left out.

Obsidian is the larger, older and more widely used tool, and for most people who already use it the answer is to stay. This page says where the two differ, who is better served by which, and what an import of a vault keeps. The sibling page compares [Agaric and Logseq](COMPARISON-LOGSEQ.md).

## One difference explains most of the others

- **Obsidian's unit is a file.** A vault is a folder of Markdown files that any other tool can read and change. Properties, links, tasks and embeds are text in those files, and a paragraph becomes addressable only once a `^id` is added to it.
- **Agaric's unit is a block.** Every paragraph is a row with its own id in one database, written as operations and merged through a CRDT. A page is a block that holds blocks, and links, tags and references store ids, not names.

Obsidian is ahead wherever files being the truth matters: other editors, any sync or backup tool, git, an agent that just reads the folder. Agaric is ahead wherever addressable blocks and recorded operations matter: properties and task state on any block, references that survive renames, history per block, and sync that merges edits to one block character by character.

## The differences that decide it

| | Obsidian | Agaric |
| --- | --- | --- |
| Where notes live | Markdown files in a folder you choose | A SQLite database. A Markdown mirror folder is optional and desktop only; it can be the vault folder you already have |
| Licence and price | Closed source, free for personal and commercial use. Sync and Publish are paid subscriptions | Free software (GPL-3.0-or-later). Nothing to buy |
| Sync | Obsidian Sync: any network, through Obsidian's servers, end-to-end encrypted, with version history, selective sync and shared vaults. Or a third-party tool such as iCloud, Syncthing or git | Directly between your own paired devices. They pair on one local network, or by QR code or pairing code through an opt-in relay run by a third party (n0, iroh's maintainers); after that they sync from anywhere through that relay while both apps are open. No account, no subscription, and not a hosted service: no remote version history or selective sync. Android syncs only in the foreground |
| Phones | iOS and Android, from the stores, with widgets, quick capture and sharing from other apps | Android as a sideloaded APK. No iOS |
| Extending it | A community plugin API and directory, themes, CSS snippets, a CLI and a URI scheme. Plugins are not sandboxed: they inherit the app's access | No plugins or scripting, so no third-party code runs in the app. A custom stylesheet, rebindable keys, `agaric://` links, and an MCP server |
| Who makes it | A company with paying customers and independent security audits | One maintainer. The desktop app is also in the Snap Store and the Microsoft Store; the installers on GitHub carry no developer signature |

## Feature by feature

The table is the summary. [The feature matrix](COMPARISON-OBSIDIAN-MATRIX.md) has the row-by-row detail, with a status and the code behind each Agaric cell, and ends with a [scorecard](COMPARISON-OBSIDIAN-MATRIX.md#scorecard) that counts the rows by status. Counted that way, Agaric is behind Obsidian core in more rows than it is level or ahead; its leads are structural (addressable blocks, properties on any block, merging sync, history, the licence) and Obsidian's are reach and surface.

| Area | Obsidian | Agaric |
| --- | --- | --- |
| Editing | Live Preview, source mode and reading view over one file | Block mode with the Markdown syntax shown at the cursor; page mode (the whole page as one document, off by default, with a block cap per page); *Edit as Markdown* for the page as plain text |
| Outlining | Lists in a document | The whole app is an outline: indent, drag, zoom, collapse, multi-select and move blocks |
| Editor extras | Vim key bindings, multiple cursors, `%%comments%%`, highlight colours, slides | Highlight colours, Obsidian's six in its form; none of the rest. A comment arrives as a visible comment callout |
| Tables, math, diagrams, callouts, footnotes | All built in | All built in; callouts show in a fixed set of styles |
| Links | `[[Note]]`, `[[Note#Heading]]`, `[[Note#^id]]`; names in the file | The same forms can be typed, or picked: `#` after a page's name lists its headings. Stored as ids and shown as chips. A rename changes no other block |
| Embeds | `![[Note]]`, headings, blocks, images, audio, video, PDF | Pages, headings and blocks, live, a row with its checkbox, which ticks in place, and read-only property chips; no attachments |
| Backlinks | Linked and unlinked mentions, and an outgoing links pane | Linked and unlinked references with filters, and an outgoing links section |
| Properties | In a note's YAML front matter, so per file: text, list, number, checkbox, date, date and time | On any block or page: text, number, date, date and time, select, reference, boolean, URL, and a list of any of them but boolean |
| Tables of notes | Bases: table, list, cards and kanban layouts over files, with computed columns ("formulas"), summaries and grouping; dragging a kanban card changes its property | Query blocks as a list or a table whose cells edit their block's properties and task state; Advanced Query with grouping, summaries and a board whose cards move by dragging or from a menu. Rows are blocks. No computed columns, no cards layout |
| Tags | `#tag` and nested `#a/b`, renamed, moved and nested from the Tags view; clicking a tag searches for it | `#tag` and nested `#a/b`, renamed everywhere from one place; boolean tag queries; each tag has a page for notes on it, and for the properties its blocks are offered, shown as a table |
| Tasks | Checkboxes and `task:` search in core. The help documents no due dates, priorities or recurrence for tasks; community plugins such as Tasks add them | States, priorities, due and scheduled dates and repeat rules on any block; an Agenda; a task dragged from one day to another in every journal view; due-date notifications on desktop while the app runs and on Android even with it closed. Reads and writes the Tasks plugin's emoji fields on import and export |
| Daily notes | A core plugin: one note per day from a template | A journal with day, week, month, stream and agenda views, week and month with each day's first words and tasks |
| Search | Operators (`file:`, `path:`, `tag:`, `task:`, `[property:value]`), regex, `OR`, negation, embedded queries | Full-text search with typed filters (`tag:`, `state:`, `due:`, `prop:`), regex, find and replace in a page and across pages, query blocks |
| Canvas | Core: cards of text, notes, media and web pages, with groups, saved as JSON Canvas | A page can be a canvas: its blocks as cards with shapes, colours and labelled connectors, edited by mouse, keyboard or a tablet finger, viewed on a phone. No groups, no note or file cards, not JSON Canvas |
| Graph | Global and local, with colour groups | Global and local |
| Windows | Tabs, stacked tabs, pop-out windows, saved workspaces | Tabs, back and forward. Except on a phone, a second page can sit beside the first in a side pane, to read, not to write in |
| Contexts | Separate vaults | Spaces inside one database, each with its own journal, pages, tags and property definitions |
| PDF | A viewer, and export of a note to PDF. Annotation is on the roadmap, not shipped | A viewer with highlights and pinned comments, each saved as a block. *Print…* hands a page to the system's print dialog; no export to PDF of its own |
| Voice | An audio recorder; voice capture with transcription on iOS and on Android 13 and later | `/voice` records a voice note; the system voice reads a block or page aloud on macOS, Windows and Android. No transcription |
| Web capture | An official Web Clipper for the major browsers | None. Pasted HTML becomes blocks, an `agaric://capture` link opens Quick Capture on desktop, and on Android text shared or selected in another app opens it |
| Publishing and sharing | Obsidian Publish; shared vaults through Sync; real-time collaboration is on the roadmap | None; single user by design |
| History and recovery | File recovery snapshots on the device; version history in Sync | Every change is an operation: history per block and page, restore to a point, an in-app Trash. Old operations are compacted after a retention period. A daily copy of the database is kept beside it, and Settings restores one |
| Agents and automation | A CLI that drives the running app, `obsidian://` links, a headless client for Sync and Publish, and official agent skills and connectors. An agent can also edit the files directly. An MCP server is on the roadmap, not shipped | An MCP server with an agent per client: its own token and spaces, each read-only or read-write, edits named in History and undoable. `agaric-mcp call` for scripts ([a guide](docs/guides/second-brain-with-an-agent.md)) |
| Importers | An official importer for Notion, Evernote, OneNote, Apple Notes, Google Keep, Bear, Roam, Logseq and more | Markdown, Obsidian vaults, Logseq graphs, Org, Notion, Evernote, Joplin, bibliographies |
| Languages | Many interface translations; right-to-left layout | English, German, Spanish, French and Portuguese, each complete, and a documented path to add more ([docs/TRANSLATING.md](docs/TRANSLATING.md)). Right-to-left blocks in notes, mirrored; not a right-to-left interface |
| Encryption at rest | None for the local vault | None for the local database |
| Telemetry | None | None |

## Where Obsidian is the better tool

- **You want your notes as files**, readable and editable by anything, with any backup or sync tool.
- **You want sync that does not need both devices open at once**, or you use an iPhone or iPad.
- **You want plugins**, community themes, a CLI, or a workflow someone has already built.
- **You keep a database of notes**: Bases' cards layout and computed columns (#6757), over files, with a board for any property.
- **You think visually**: a Canvas that holds notes, files and web pages in an open format, sketches on mobile, and drawing through plugins.
- **You clip the web, publish a site, or share a vault.**
- **You want Vim keys, multiple cursors, split or pop-out windows.**
- **You need the interface in a language Agaric does not ship yet**, or laid out right to left.
- **You want a company, security audits and phone apps in the stores behind the tool.**

## Where Agaric is the better tool

- **Outliner first.** Blocks, zoom and references are the model, not a layer over a document.
- **Tasks and a journal without plugins.** States, dates, priorities, repeat rules, an Agenda, week, month and stream views, and dragging a task between days are built in.
- **Sync between your own devices at no cost**, merging concurrent edits block by block: with no third party on one local network, and across networks through an opt-in relay a third party runs.
- **Properties and task state on any block**, with select and reference types.
- **Rename safety and history.** Links hold ids, and every change to every block can be inspected and reverted.
- **PDF highlights and comments as blocks**, today.
- **Scoped agent access.** Each MCP client has a set of spaces, reading and writing in some and only reading others if you like, and its edits are named and undoable.
- **Free software**, with no third-party code running inside it.

## Moving from Obsidian

Settings › Data has two ways in. The *Obsidian vault* button imports a copy of the vault. On desktop, the Markdown mirror's *Open a folder of notes…* imports it into a new space, then keeps the folder where it is as that space's mirror folder (#6540). [docs/features/import-export.md](docs/features/import-export.md) has the full rules.

**Kept:** each note as a page, with folders in its title (`Projects/Plan`); `[[wikilinks]]`, labels and aliases; `#Heading` and `#^id` anchors as references to those blocks; `![[Note]]` embeds; front-matter properties, tags and aliases; `- [ ]` tasks with the Tasks plugin's date, priority and recurrence fields; callouts; attached images and files, with image widths.

**Changed or lost:**

- A vault kept in place is not rewritten: a file changes only when its page changes in Agaric, and then only in the lines of the blocks that changed; an edit made in the folder is read back in, and many files changed at once ask first. `.obsidian/`, attachments and the files the import does not take stay as they are.
- A YAML list is kept item for item, except under a key defined to hold one value, where its items are joined by a comma.
- `.canvas` and `.base` files are not imported, and video files are skipped (a `.webm` is taken as audio).
- Dataview, Templater and other plugin code blocks stay as text.
- A comment block becomes a comment callout: its text is kept and marked as an aside, but shown. A `%%comment%%` inside a sentence stays text.
- A link becomes an id. Every text surface (export, copy, *Edit as Markdown*, the mirror) writes it back as `[[Title]]`.

An export from Agaric is Markdown that Obsidian reads: wikilinks, `^id` block links, `![[ ]]` embeds, front matter and Tasks-style fields.

### What you will miss, or trip over, at first

- **Your notes live in a database.** On desktop the vault folder can stay in step with it (#6540), but only one Agaric device can mirror a folder, phones mirror nothing, and a device that keeps a vault in place mirrors no other space.
- **Every paragraph is a block.** A page is an outline, with a handle per paragraph, until you turn on page mode (off by default, #6536). There is no reading view, and pages past the page-mode cap stay in blocks (#6224).
- **Your plugins do not come with you.** Dataview and Templater blocks arrive as code, and there is no Excalidraw or community theme. Only the Tasks plugin's dates, priorities and recurrence are read.
- **Folders are part of the title**, and Pages shows them; spaces separate work from personal.
- **A date and time arrives as text** under a key the space has not declared Date & time (#6758).
- **One page to edit at a time.** Beyond a side pane to read in, which a phone lacks, there is no split, no pop-out window, no saved workspace (#6550).
- **Editor habits.** No Vim keys, no multiple cursors, and comments show (#6751).
- **A tag name holds no spaces.**
- **Sync means pairing on the same Wi-Fi, and the phone's app open** (#6740). Away from that network, pairing by QR code or pairing code, and syncing, go through an opt-in relay a third party runs (#6519, #7414). Android only, installed from a file (#79). No iPhone or iPad (#6739).
- **Capture is thinner.** No web clipper (#6753), and Android takes only text from other apps, into Quick Capture (#6555).
- **Five interface languages, and no right-to-left interface** (#6750).

## Sources

Obsidian, read in November and December 2026:

- <https://obsidian.md/pricing>, <https://obsidian.md/sync>, <https://obsidian.md/license>, <https://obsidian.md/privacy>, <https://obsidian.md/security>, <https://obsidian.md/download>
- <https://obsidian.md/changelog> and <https://obsidian.md/roadmap>, including <https://obsidian.md/changelog/2026-12-22-desktop-v1.16.2/>, <https://obsidian.md/changelog/2026-12-22-mobile-v1.16.2/>, <https://obsidian.md/changelog/2021-07-07-mobile-v1.0.0/>
- The help, from its source at <https://github.com/obsidianmd/obsidian-help>: storage, properties, tags, internal links and embeds, Bases and its layouts, search, core plugins, file recovery, PDFs, Sync (security, plans, conflicts, selective sync, shared vaults, headless), plugin security, the CLI, the URI scheme, connectors, mobile, import, Web Clipper
- <https://github.com/obsidianmd/obsidian-releases>, for the licence statement and the signatures of the 1.16.2 downloads

Not confirmed from those sources, and so not claimed above: whether search indexes attachment text, read aloud in Obsidian, and what the Tasks and Dataview plugins do beyond the fields Agaric's importer reads.
