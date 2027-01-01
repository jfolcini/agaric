<!-- markdownlint-disable MD060 -->
# Import & Export

## Import (Settings → Data)

Settings → Data has one import button per source: *Markdown, text or Org files*; *Folder* (a Logseq graph, a Notion export or any folder of Markdown, recognised automatically); *Obsidian vault*; *Evernote* (`.enex`); *Joplin* (`.jex`); and *Bibliography* (`.bib`, `.json`).
The folder and Obsidian vault buttons open the system's folder dialog, also on Android, which then asks whether Agaric may read the folder; it refuses the top of the phone's storage and *Download* itself, so there the notes go into a folder of their own first.
Imports land in the **active space**, which the card names under its title; to import into another space, switch first.
The one exception is restoring an all-spaces export, below.

While an import runs, the button you pressed says *Importing...* and the card shows which file of how many is being read and its block count, with a *Cancel* button that stops between files and reads *Stopping...* until the one under way is done.
It goes on when you leave Settings, or switch to another space: the pages still go to the space it started in, coming back shows where it is, and its questions and a toast with the outcome appear wherever you are.
One import runs at a time.
Then a summary gives the pages imported, blocks created, properties set and existing pages updated, a *View* button opens the imported page, or Pages after more than one, and a list names each file that failed, with the reason, and each warning; it is folded when it holds more than three.
An import that brought nothing in says so in red, and a `.zip` in the folder is named with the advice to unzip it first.
A file that cannot be read is one of those: the rest of the folder still imports, except that a Logseq graph whose `logseq/config.edn` cannot be read imports nothing, since that file says how its journals are dated.
In an import of several files, a warning about one names it.

- **Files and folders.**
  Each `.md`, `.markdown`, `.mdx` or `.txt` file becomes a page titled by its file name; each `.org` file goes through the Org import below.
  A Markdown or text file that opens with a UTF-16 byte order mark is read as UTF-16. Any other that is not UTF-8 is read as an older Windows text file, and one that is UTF-8 with broken letters shows them as `�`: a warning names the file in both of those cases.
  A folder imports every such file, and the folder path becomes a namespaced title (`Projects/Plan`).
  Hidden files and folders (`.obsidian/`, `.DS_Store`) are skipped, and so are other files no note embeds or links.

### What import understands

Pasting, *Edit as Markdown* and agent writes read the same syntax, except that they bring no files and do not read the Logseq and Org forms marked below.

- **Links.**
  `[[Page]]`, `[[Page|label]]`, Logseq's `[label]([[Page]])` and, in a folder, relative Markdown links to another note (`[text](Other%20note.md)`) link the page of that title in the active space, by title or alias, ignoring case; a missing page is created.
  `[[Page#Heading]]` and `[[Page#^id]]` become references to that heading or block (a folder import resolves them across notes in any order); an anchor that names nothing links the page, with a warning.
  A note whose title names an empty page that an earlier link created fills that page rather than making a twin.
- **Obsidian embeds.**
  A block that is one `![[Note]]`, `![[Note#Heading]]` or `![[Note#^id]]` becomes an embed of that page or block; an embed inside other text becomes a link or block reference.
  `![[file.ext]]` with a file extension is an attachment, below.
- **Tags.**
  `#tag` and `#[[Multi Word Tag]]` become tags, created when missing; spaces in a new tag's name become `-`, with a warning.
  What counts as a tag follows Obsidian's rule ([tags-and-links.md](tags-and-links.md#tags)).
- **Properties.**
  `key:: value` lines and YAML front matter become properties, lists included.
  `aliases`/`alias` and `tags`/`tag` become the page's aliases and tags, as Logseq's leading `alias::` and `tags::` lines do.
  Keys match existing ones ignoring case and `-`/`_` (`Priority::`, `due-date::`).
  A key with [letters beyond a to z](properties.md#names-with-letters-beyond-a-to-z) (`Größe::`) is a property only in a space that has it, your own export's too; elsewhere the line stays text.
  A value the property's type refuses stays in the block as text, with a warning; in front matter, the line becomes text in the page's first block. A page or block that already holds a value for that property keeps it.
  A page property under a key the app keeps for itself (`created_at`, `space`) becomes such text too.
  Only `template: true` makes a page a template; another value, such as Obsidian's `template: Daily`, is kept on the page, unseen, and written back on export.
  A ref property takes a page title, `[[Title]]` or a block id.
  A select value matches its option ignoring case (`Done` is `done`), and spaces in a front matter name become hyphens (`Reading time` is `Reading-time`).
  Only YAML front matter is read; TOML and JSON front matter stay text.
  An `icon` that is one emoji becomes the [page's icon](page-editor.md); any other text is kept on the page, unseen, and written back on export.
- **Title.**
  A note that opens with its own name as a heading (`# Ideas` in `Ideas/Ideas.md`, as Apple Notes writes it) imports without that line, since the page's title says it.
- **Blocks.**
  A Markdown file reads by lines, as a paste and *Edit as Markdown* do ([editor.md](editor.md#edit-as-markdown)): list items are blocks, a heading owns nothing, and a trailing `^id` anchors its block.
  A Logseq page or `.org` file reads as an outline, where a heading owns its section ([editor-and-content.md](../architecture/editor-and-content.md#storage-format)).
- **Tasks.**
  A checkbox after the list marker sets the task state: `[ ]` TODO, `[/]` DOING, `[x]` DONE, `[-]` CANCELLED.
  On a task line, Obsidian Tasks fields at the end of the first line are read: `📅` due, `⏳` scheduled, `🔺`/`⏫` first priority, `🔼` second, `🔽`/`⏬` third, `🔁 every week` (or `… when done`) the repeat rule, and `✅` a done task's completion date.
  Export, copy and *Edit as Markdown* write them back the same way.
  A field it cannot read stays text, with a warning; off a task line every signifier is text.
  Logseq and Org imports alone also read leading keywords (`TODO`, `LATER`, `WAITING`, `DOING`, `NOW`, `DONE`, `CANCELLED` and the like), `[#A]`/`[#B]`/`[#C]` priorities, and `SCHEDULED:`/`DEADLINE:` lines with their repeaters (`+1w`, `.+1m`); elsewhere those stay text.
- **Attachments** (folder imports only).
  Files a note embeds or links (`![[scan.pdf]]`, `![](pic.png)`, `[paper](paper.pdf)`) are found in the picked folder (relative to the note, else by name) and attached, keeping Obsidian image sizes (`![[pic.png|300]]`).
  A file name with spaces needs `<…>` or `%20`, as in CommonMark.
  A single-file pick brings no attachments.
  Video and other types Agaric does not attach are skipped with a warning, but every `.webm` is taken as audio, so a video in one plays without its picture; the file itself is kept whole.
  A file over 50 MB, one that cannot be read, and what takes the files of one note past 512 MB (on Android, 50 MB for an Evernote or Joplin note) are left out, each named in a warning.
  The note comes in all the same, its link as written; a page it merges into that holds the file already keeps it.
- **Highlight, math and comments.**
  Logseq's `^^x^^` becomes a highlight, LaTeX `\(x\)` and `\[x\]` and GitHub's ```` ```math ```` become math, and Obsidian's coloured highlights keep their colour.
  A block that is one Obsidian `%%comment%%` becomes a quiet `> [!comment]` callout; export writes it back as a callout, which Obsidian shows rather than hides.
  A comment inside a sentence stays text.
- **Logseq and Org blocks.**
  In Logseq and Org files, `#+BEGIN_NOTE`, `TIP`, `IMPORTANT`, `CAUTION`, `WARNING` and `PINNED` become callouts and `#+BEGIN_QUOTE` a quote; other `#+BEGIN_` blocks stay text.
  `id::` lines and `((uuid))` references become block references, `{{embed ((uuid))}}` an embed, `collapsed::` folds the block on this device, `heading::` makes it a heading, and `:LOGBOOK:` drawers are dropped with a warning.
  Logseq image sizes (`{:width 300}`) are kept.
- **Logseq queries.**
  In a Logseq graph, a `{{query …}}` block becomes a [query block](../SEARCH.md#filter-syntax) when every clause has an equivalent filter (task, priority, page tags, property, page, text, and/or/not).
  Anything else (`between`, `namespace`, `sort-by`, a plain `[[page]]`, …) stays as a `logseq-query` code block marked *not translated*, counted in one warning.
  Advanced queries (`#+BEGIN_QUERY`) stay text.
- **`Tag/` pages.**
  Any imported page titled `Tag/x` also creates the tag `x` (spaces become `-`, with a warning), as a `[[Tag/x]]` link does ([tags-and-links.md](tags-and-links.md)).

### Logseq graph folder

A folder with `logseq/config.edn`, or with both `pages/` and `journals/`, is read as a Logseq graph.
`a___b.md` is the page `a/b`, and a leading `title::` line names the page instead.
Journals become journal pages, and links to days by their Logseq date title, with a journal file or without, resolve, following the graph's configured date formats.
A link to a page by its `alias::` or `aliases::` links that page.
A page the graph also uses as a `#tag` imports as that tag's page (`pages/project.md` with a `#project` anywhere becomes `Tag/project`), and the graph's `[[project]]` links follow it.
A numbered item (`logseq.order-list-type:: number`) is a numbered block, Logseq's other `logseq.` properties are dropped, and `{{video …}}` and its like leave their address.
The times `created-at::` and `updated-at::` hold become the properties `created` and `updated`.
A property whose values are all page links (`owner:: [[Marta]]`), when new, takes pages, and a page it names without a file is made.
The `logseq/` folder is not imported.

### Restoring an all-spaces export

Picking the unzipped folder of an *Export all spaces* ZIP restores every space.
A dialog lists each space as imported into (one of that name exists) or created, and declining writes nothing.
Pages that already exist are updated after the usual question, asked for every space before anything is written; declining it cancels the whole restore, and spaces already created stay, empty.
The active space stays as it is.
History, block ids and the Trash are not restored.
Any other folder, a single space's export among them, imports into the active space.

### Re-importing

A file whose title names an existing page with content updates that page in place, as an *Edit as Markdown* save would: lines pair with blocks by id or text, new lines add blocks, and missing ones go to the Trash.
The import lists those pages and asks first, except about a page with only empty lines and no properties, tags or aliases of its own, such as a day you opened and left; a page's history can revert its update.
An update too large to undo in one step fails that file.
Re-importing the same file, or an export of the space, changes nothing.
Two files of one import with the same title make two pages (`Title (2)`), with a warning; importing them again updates both.

### Evernote (`.enex`)

Each note becomes a page titled by its file name and title: `Work.enex`'s note `Meeting` is `Work/Meeting`, and a `/` inside a title stays part of it.
The body is converted to Markdown (headings, lists, links, emphasis, code, checkboxes, tables) and imported as a Markdown file is; an encrypted block becomes a warning callout.
Note tags become page tags; the created and updated dates and a web clip's URL become the properties `created`, `updated` and `source-url`, beside `source: evernote`.
Evernote tasks become task blocks with their state, due date and reminder (as the scheduled date); a note reminder becomes a task named after the note.
Images, PDFs, text, audio and archives become attachments; Office, video (but not `.webm`, [as above](#import-settings--data)) and other files are skipped with a warning.
A link to another note of the same file becomes a page link; other Evernote links stay as written, counted in one warning.
Not imported: a task's flag and recurrence, other note attributes (author, location), and styling such as highlight, colour and underline.

### Joplin (`.jex`)

Each note becomes a page titled by its notebook path (`Projects/Roadmap/Note`), and goes through the same import as a Markdown file; an HTML note (a web clip) is converted first, as an Evernote body is.
Note tags become page tags; the created and updated dates become `created` and `updated`, beside `source: joplin`.
A to-do opens with a task block named after the note, with its state and due date.
Attachments are kept as for Evernote.
Links to other notes (`:/id`, `joplin://id`) become page links.
Not imported: reference-style and HTML links to notes (they stay Joplin links), encrypted items (skipped and counted), a note's location, author and source URL, and image sizes.

### Notion export

Unzip Notion's *Markdown & CSV* export and any `.zip` inside it, and pick the folder; a folder whose files carry Notion's page ids in their names is recognised as one.

- **Kept:** each page, titled by its heading, which holds what its file name cut or left out (`Trip: Oslo`; a heading with `[`, `]`, `|` or `#` stays a heading, and the file name is the title), and nested by folder; links between pages; a database row's `Key: value` lines as page properties (`Due date` becomes `due-date`, `Finished?` becomes `finished`, `Tags` the page's tags); a relation as links to its pages, in a property that takes pages when it is new, but as text when two pages have one of those titles; `<aside>` as a note callout with its emoji; a `<details>` toggle as an open callout titled by its summary.
- **Databases:** each row imports as a page with its properties, and the link to the database's table (`.csv`) becomes a [query block](../SEARCH.md#filter-syntax) that shows those pages as a table.
  A table no page links to is skipped, counted in one warning.
- **Dropped:** a date loses its time, with a warning, since a date property holds none.
- **Dates:** a value that is one date (`December 30, 2026`, with or without a time) becomes a date, and its property, when new, a date property, unless an earlier page of the import held other text under it; a range stays text.
- **Values Agaric lacks:** one its property refuses (such as `Status: In progress` against the built-in `status`) becomes text in the page's first block, with a warning.
  A property whose name has no letter a to z or digit (`状态`), or is one the app reserves (`Space`), stays text above the page's own, with a warning.
  `Created at` becomes the property `created`, which is text.
  An empty value is left out, but lines under a first line that ends in its colon (`Ingredients:`) stay text.

### Org (`.org`)

- **Kept:** headlines become blocks nested by their stars, with task keywords, priorities and planning lines read as above; custom `#+TODO` keywords map to TODO before the `|` and DONE after it.
  `#+TITLE` names the page (else the file name).
  `#+FILETAGS` and `:tags:` become tags, `:PROPERTIES:` drawers properties.
  `[[url][desc]]`, `[[Page][desc]]`, `[[file:other.org]]`, `[[file:pic.png]]` and `[[id:…]]` become links, page links, images and block references.
  Source and example blocks become code blocks; tables stay text.
- **Dropped:** `# comment` lines and `CLOSED:` stamps.
  Not read, so left as text: Org emphasis (`*bold*`, `/italic/`), and links to a heading or custom id.
  There is no Org export.

### Bibliography import (BibTeX / CSL-JSON)

*Import bibliography* accepts `.bib` (BibTeX) and `.json` (CSL-JSON) files, and makes each entry a **reference page** in the active space.

- The page title is `{first-author family name} {year}` ("Smith 2024"), else the citation key; a title already taken gets the citation key appended.
- Each entry gets the properties `citation-key`, `title`, `authors` (a list), `year` (a number), `doi`, `url`, `journal`, `abstract` and `reference-type`.
  A key the space already uses keeps its type: the import adapts its values to it, and only a key the space has never used is declared with the type above; the summary warns about each key it did not declare.
- Re-importing skips entries whose `citation-key` (or else `doi`) already exists in the space, and counts them.
- BibTeX `@string` macros and `#` concatenation are not expanded (those entries warn), and LaTeX beyond accents and common escapes stays literal, with a warning.
  `journal` falls back to biblatex's `journaltitle` or `booktitle`, and `year` to `date`.
  Unbalanced braces fail the import, naming the line.
- Authors and journals are text, not linked pages.

## Export

### Per-page export

The page header's menu → *Export* → *Copy as Markdown* (`Ctrl+Shift+E`) copies the page to the clipboard.
*Save as Markdown file*, beside it, saves the same text as `<title>.md`, with characters a file name cannot hold made `_` and a long title cut short.
On Linux and Windows the file goes where the webview's downloads go.
On macOS and Android Agaric writes it into Downloads itself and numbers a taken name (`notes (1).md`) rather than overwrite it; on Android a toast names the file.
On Android, *Share…* in the same menu gives the page's title and text, with no formatting or properties, to the app you pick; a page too long for that has to be saved as a file.
Every other file the app saves but the ZIP exports (an attachment, a diagram's SVG) is saved the same way.

- The file opens with YAML front matter holding the page's properties, aliases and tags (and `template` on a template page), then a `# Title` line, then the blocks laid out as in *Edit as Markdown*.
  Block properties follow their block as `key:: value` lines; dates and times are written with their offset, and ref values as `[[Title]]`.
- Links and tags are written as `[[Title]]` and `#tag` (`#[[name]]` where the bare form would not read back), so a re-import resolves them.
- Block references and embeds are written as Obsidian links and embeds (`[[Page#Heading]]`, `[[Page#^id]]`, `![[Page]]`), and a referenced block ends in its `^id`, so a folder import of the export restores them.
  A reference that could not read back (a block of another space, a deleted block) keeps its `((id))`.

The exported text uses the same format as *Edit as Markdown*, block copy and the agent tools, so it pastes and re-imports as the same blocks ([editor.md](editor.md#edit-as-markdown)).

### Export-as-ZIP (Settings → Data)

Two rows: **Export this space** and **Export all spaces** (one top-level folder per space).
The ZIP goes to the device's Downloads folder on every platform, under a numbered name when its own is taken, and has that name only once it is complete; an export that fails leaves nothing there.
The attachments are copied into it from disk, so their total size is limited only by the free space; on Android the export needs twice its own size while it runs.

- One Markdown file per page, with namespaces as folders and the same front matter as the per-page export; the path names the page, so there is no `# Title` line.
- Attachments go into `assets/<id>/<name>` and are linked by relative paths, so they open in other tools; a file no block text links is listed on an `attachments::` line.
- The space's property definitions, the titles a file name could not spell (`a:b` is filed as `a_b.md`), and each tag's colour, offered keys, their defaults, its table's columns, sort and filters (but for a filter that names a page) and the properties that take its pages go in `.agaric/space.json`, so a folder import of the unzipped export brings back typed values, titles, tags' colours, keys, defaults and tables, templates, completion dates and attachments.
- If any page or attachment could not be exported, the ZIP gains an `.agaric/export-report.txt` listing what was skipped, and the toast says so.

### Markdown mirror (Settings → Data)

The mirror keeps a folder of Markdown, readable by Obsidian, in step with your notes in both directions.
It is off by default, desktop only, and set per device; on Android the card says the mirror runs in the desktop app only.
Logseq, Evernote, Joplin and Org formats are import-only.

**Turning it on.**
*Choose folder…* turns it on and *Turn off* stops it.
The folder must be empty or one this device's mirror created (hidden files such as `.git` do not count); a folder another device mirrors to, a non-empty folder Agaric did not create, and the app's data folder are refused, with the reason shown.

**What it writes.**
The mirror's switches show once it has a folder.
Every page of every mirrored space is a `.md` file, one folder per space with namespaces as subfolders, kept up to date as pages change.
A file holds the page's front matter, then its blocks as *Edit as Markdown* writes them, with block ids only where something refers to the block.
A file keeps its own formatting (`*` bullets, indents, key order, CRLF line ends) until a block is edited in Agaric, which rewrites only that block's lines.
*Spaces mirrored* lists every space with a switch, all on by default; turning one off removes the files Agaric wrote unchanged and leaves the rest.
*Copy attachments into the folder* (off by default) copies each linked file into `assets/<id>/<name>`, as the export does, so the folder reads on its own in another editor; a copy you change there is never overwritten.

**Reading changes back.**
*Read changes back* (on by default) reads outside changes in once a file stops changing:

- An edited file updates its page as an *Edit as Markdown* save would; changes made in Agaric meanwhile are kept, and a block both sides changed is kept twice, with a warning.
  A property both sides changed takes the file's value, and one that a side deleted and the other changed stays as the page has it; a warning gives the value lost.
- A new `.md` file in a space's folder becomes a page titled by its path; a file whose title is taken, or whose name starts with a dot, is not read.
- A renamed or moved file renames or moves its page, to another space if it moved into that space's folder.
  A move the page cannot make (the title is taken) is not made, and the file is listed.
- A deleted file sends its page to the Trash after a few seconds, in case it turns up renamed.
- One Undo reverts a change read in while its page is open, the page's history any change at any time, and one toast sums up pages created, renamed, moved or trashed.

Until read, an edited file is listed under *Changed outside Agaric; not read in yet*, unless the mirror is paused, when it does not look; a file that cannot be read (empty, not UTF-8, or too large a change to undo) is listed under *Could not be written or read*.
With *Read changes back* off, Agaric still writes every page and never overwrites a file changed elsewhere, but nothing outside reaches Agaric, so a folder kept in git or a synced backup can be rolled back safely.
Turning it on, or choosing a folder that changed while the mirror was off, lists the changed files as *Edited*, *New* and *Gone* and reads them only after *Read them in*.

**When many files change.**
Many files of one space changed or deleted at once (a subfolder removed, a checkout, a replace across files) are held: nothing is read back, *Read changes back* turns off, a toast says so, and Settings › Data names the space with a *Review…* button.
*Review…*, or turning *Read changes back* on again, lists the files and asks; putting the files back turns it on by itself.
Renaming a well-linked note in Obsidian can trigger this; turn off *Ask before reading in many changes*, which *Show the setting* in that question goes to, to read such changes unasked.

**Safety.**
The mirror never empties or rolls back your notes.
It pauses, writing and reading nothing, with a notice that stays until it resumes and the reason in Settings, when the folder is missing or emptied, its `.agaric-mirror` marker is gone or names another device, or the notes are older than the folder (after a restore from a backup, or a [daily snapshot restore](#daily-snapshot-settings--data)).
Choosing the folder again resumes it: every page is written, no file is removed, and a file that differs from its page is listed rather than read in.
A folder opened in place (below) does not resume that way: put its files back if it was emptied; if the notes are older, turn the mirror off and open the folder again, which imports it into another new space.
A folder whose marker names another device, as when two devices mirror one synced folder, does not resume: give each device an empty folder of its own.

**Open a folder of notes.**
*Open a folder of notes…* keeps an existing Obsidian vault or Markdown folder where it is.
Its notes are imported into a new space named after it, a preview lists what Agaric would rewrite once a block changes, and on confirmation the folder becomes that space's mirror in place: no file is rewritten until its page changes, and attachments are not copied.
A note whose file is not UTF-8 is imported too, but its file is left alone, and its page is written nowhere until that file is moved or deleted.
The import goes on if you leave Settings, as any other does, and the preview then appears wherever you are.
*Turn off* gives the folder back as it was.
A Logseq graph is refused, with a pointer to the importer.

### Daily snapshot (Settings → Data)

Each day, shortly after it starts (or after midnight in a session left open), Agaric writes a copy of the database beside it in the data folder, `notes.db.daily-<YYYY-MM-DD>`, and keeps the newest few (fewer on Android), deleting older ones.
Attachments are not in it; they are files in the same folder.
A day with too little free disk space, or a failed write, takes no snapshot; the log says why and Agaric runs either way.

The *Daily snapshot* row, on the Data tab's *Backup* card, says when the last one was taken; on desktop its *Open folder* button opens the data folder (on Android the folder is private to the app).

**Restoring one.**
*Restore…* lists the snapshots and, once you confirm, restarts Agaric with the chosen snapshot in place of your notes.
The notes it replaced are kept beside the database as `notes.db.pre-restore-<time>`, and files attached since the snapshot in `notes.db.pre-restore-<time>.attachments/`; both are deleted 30 days after the restore.
The device keeps its pairings and starts a new sync identity, so at the next sync paired devices send back every edit this device had sent them since the snapshot; an edit that reached no other device is only in what was kept.
A snapshot that is gone or will not open is not restored: Agaric starts as it was, and a message that stays until dismissed says what stopped the restore and which snapshot file it was; `logs/agaric.log` in the data folder has it too.
A restore interrupted after the notes were moved aside ends in the *Agaric failed to start* dialog (on Android, the *Agaric couldn't open your notes.* screen), and the next start finishes it.

After a restore the Markdown mirror pauses and *Read changes back* is turned off.
Sync with your paired devices first, then choose the folder again to resume; files that differ from their pages are listed, not read in.
A folder of notes opened in place is turned off and [opened again](#markdown-mirror-settings--data) instead.

**Do not copy a snapshot over `notes.db` by hand on a device that has synced:** only *Restore…* gives the device the new sync identity that lets its paired devices send back newer edits, and a hand copy can break sync for good or silently lose edits.
If the vault will not start, see [Troubleshooting](../TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open), which also covers the `notes.db.pre-migration-…` backups taken before an update; on a synced device, re-import an export instead ([Export-as-ZIP](#export-as-zip-settings--data)).

## Pitfalls to know

- **Editing an imported block rewrites it in Agaric's Markdown spelling** (`_x_` becomes `*x*`, `* item` becomes `- item`); just opening it changes nothing.
- **Importing the same files on two devices makes two copies.**
  After they sync, one device renames its newer pages `Title (2)` ([sync.md](sync.md#how-sync-runs)).
  Import on one device, then sync.
- **Front-matter lines Agaric cannot read become text in the page's first block, with a warning that names each;** the page and the rest of its front matter still import.
  Text between two `---` lines at the top of a file or a paste that names no key is not front matter: it is read as text.
- **Export does not include device-local state** (drafts, recent pages, sidebar width, keyboard customisations).
