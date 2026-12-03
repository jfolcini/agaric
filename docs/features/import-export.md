<!-- markdownlint-disable MD060 -->
# Import & Export

## Import (Settings → Data)

Settings → Data offers one row per source, each with its own button: Markdown, text or Org files, a folder (labelled for a Logseq graph, a Notion export or any Markdown folder, which it tells apart below), an **Obsidian vault**, **Evernote** (`.enex`), **Joplin** (`.jex`), and a bibliography file.
In the desktop app the folder and Obsidian vault buttons open the system's folder dialog and read the folder from disk; a phone keeps the browser's folder picker.

- **Markdown** files.
  Import is per file: each `.md`, `.markdown`, `.mdx` or `.txt` file is read as Markdown and becomes a page titled by its file name without the extension, and each `.org` file goes through the Org import below.
  Picking a folder imports every such file inside it independently — each file's relative path builds a namespaced page title, so the folder structure is reflected in page titles.
  A folder's files that its notes embed or link are their attachments; any other file that is not an image or a PDF is skipped and counted in one warning, and hidden files and folders (`.obsidian/`, `.DS_Store`) are skipped without one.
- **What import resolves:**
  - `[[Page Name]]` wiki-links — resolved within the active space to the page with that title (ignoring case, Unicode form and spaces at its ends), else the page with that alias; otherwise the page is created.
    Where several pages hold the name, the oldest (the lowest id) is linked.
    A title holding a `#` (`[[C# Notes]]`) is that page when it exists; otherwise the text before the `#` is the page and the rest a heading or block anchor.
    An anchor into another page is a reference to the block it names there, the page's first heading with that text in document order (as Obsidian resolves a repeated heading) or its block with that `^id` (an export writes a reference to another page's block as `[[Page#^id]]`); any other anchor links the page, with a warning.
    A folder import links an anchor into another note of the folder once every note is imported, whichever order they import in: `#^id` names the block whose text ended in that `^id`, and the marker leaves the block's text.
    On a folder import, a relative link to another note of the folder, a file of any note extension (`.md`, `.markdown`, `.mdx`, `.txt`, `.org`) whose destination is bare, `<…>` or titled (`[text](Other%20note.md)`, `[text](<Other note.txt>)`, `[text](Other.md "Title")`), is a `[[link]]` to the page that file imports as, labelled `text` when that differs from the title; a `#Heading` or `#^id` fragment (`[text](Other.md#Heading)`) is the link's anchor, read as that of `[[Other#Heading|text]]`, and a `%23` is a `#` of the file's name.
    A Markdown note links an `.org` file by its file name, not its `#+TITLE`.
    A file whose title names an empty page (the placeholder an earlier file's link created; the oldest where several share the title) fills that page instead of creating a twin; a page of that title with content is updated in place, as below.
    `[[Page|label]]` and Logseq's `[label]([[Page]])` keep the label (`[[ULID|label]]`); a label equal to the page's title is dropped, and one on a link that becomes a block reference is dropped with a warning, since a block reference carries no label.
    A title holding a `|` wins the same way a `#` does: the link text is tried whole, then up to each `|` from the last, and the first that names a page is the link, the rest its label (`[[A | B|see]]` is the page `A | B` labelled `see`); only when none names a page does the first `|` start the label.
  - **Obsidian embeds** (`![[…]]`, [Obsidian's embed syntax](https://obsidian.md/help/embeds)).
    A block that is one `![[Note]]` becomes an embed block of that page (`{{embed [[…]]}}`), `![[Note#Heading]]` one of the heading's block and `![[Note#^id]]` one of the block carrying that `^id`; an anchor that names no block embeds the page.
    An embed inside other text is a link, or a block reference where its anchor names a block, since an embed is a whole block.
    A target with a file extension (`![[img.png|100]]`, audio, a PDF) is a file: an attachment, as below.
    A paste, every MCP content write and *Edit as Markdown* (each block the save changes or creates) read a note embed the same way, with a name that has no page created as a `[[Name]]` creates it; a file embed stays text there, since none of them brings the file.
  - `#tag` and `#[[Multi Word Tag]]` hashtags — resolved to an existing tag of the same name, case-insensitively, or created, then rewritten to canonical tag references.
    A tag created from a name holding whitespace takes it as `-` (`#[[Multi Word Tag]]` becomes `Multi-Word-Tag`) and the import warns, since a new tag name holds no whitespace; a front-matter `tags:` item is read the same way.
    A `#name` is a tag only when the name holds a non-digit and the `#` starts the text or follows whitespace, as in Obsidian: `#42`, `(#tag)`, `"#tag`, `it&#39;s`, `[#A]`, `x.com/#install`, `\#tag` and a `#` inside a URL or link destination stay text.
    Typing `#` in the editor follows the same rule (see [tags-and-links.md](tags-and-links.md#tags)).
  - Properties — inline `key:: value` lines and YAML front-matter `key: value` scalars and lists (a list item for item, under a key with no definition too; joined by a comma under a key of one value), the repeat rule (`repeat`, `repeat-until`, `repeat-count`) included.
    A `key:: value` value in double quotes reads as a JSON string, as the export writes one holding a line break.
    Logseq's page properties, the `key:: value` lines before the first block, are front matter too: `alias::` is the page's aliases and `tags::` its tags (created when missing), each a comma-separated list whose items may be written `[[Page]]` or `#tag`; any other key, `title::` included, is a page property and the page keeps its file-name title except in a Logseq graph folder (below).
    In YAML front matter `aliases:` and `tags:` are the page's aliases and tags, and so are Obsidian's older singular `alias:` and `tag:`, in either list form.
    So a page property literally named `alias` or `tag` comes back from an export as aliases or tags, and a page holding real aliases as well as such a property writes both keys into its Edit as Markdown buffer, which then refuses the save as a key written twice; a Logseq `alias::` line is already read the same way.
    A key names the built-in key or definition it matches ignoring case and `-`/`_` (`Priority::`, `due-date::`), with no aliases.
    A value its definition refuses (a select value outside the options, a date that is not `YYYY-MM-DD`, a date and time with no time, a bad repeat rule) stays in its block as the text it was written as, a refused ref value with its `[[` escaped so it links nothing, and one warning names it; the rest of the file imports.
    Front matter has no block to keep such a value in, so it is skipped with the warning.
    A ref-typed value, in front matter or on a `key::` line, is a block id of the space or a page named by `[[Title]]` or a plain title in the space (by title, ignoring case, then by alias; the oldest page where several match).
    In a folder import, a title that names another note of the same pick names that note's page even when the note imports later, as a link to it does, so the order a pick's notes import in loses no ref.
  - **Attachments**, but only on a *folder* import: the files a note embeds (`![[scan.pdf]]`, `![](pic.png)`) or links (`[paper](paper.pdf)`) are matched against the picked folder's other files and brought in, with the references rewritten: an embedded image to an image of the attachment, an Obsidian size (`![[pic.png|300]]`, `|300x200`) kept as its alt's (`![|300](…)`), a link or any other embedded file to a link to it.
    A reference is read from the note's own folder first (`../` climbs, never above the picked folder), then from the picked folder, then by filename alone; a filename several files share takes the first and warns.
    An image or link destination is read as CommonMark reads one: `<my image.png>` or `my%20image.png` for a name with a space, balanced parentheses (`a(1).png`) and an optional title; a bare `my image.png` is not an image.
    A link to a note (`.md`, `.markdown`, `.mdx`, `.txt`, `.org`), a URL, a mail address or a `#heading` is not an attachment, and a link naming no file of the folder stays as written, without a warning.
    A single-file `.md` pick has no siblings to match against, so its attachment references stay as-is.
- **How text becomes blocks.**
  A Markdown file reads the way a paste and the *Edit as Markdown* buffer read text, by lines ([editor.md](editor.md#edit-as-markdown)): a heading owns nothing, `- x` and `* x` are bulleted blocks, `1. x` and `1) x` numbered ones, `+ x` a plain one and `- [ ] x` a task, a bare `TODO` is text, and a trailing `^id` is the block's anchor.
  Only YAML front matter is read: TOML (`+++`) and JSON front matter stay a text block, and a setext heading is not one (a line over `===` is one paragraph; over `---`, a paragraph and a thematic break).
  A page of a Logseq graph or an `.org` file keeps its outline reading through the dialect, where a heading owns its section and a `TODO` keyword is a task.
  That outline follows CommonMark block structure: a list item under any marker is a block, a heading owns its section, and each paragraph and each fenced code block is a block of its own.
  The format and both readings are specified in [editor-and-content.md](../architecture/editor-and-content.md#storage-format).
- **Tasks:** a checkbox after the list marker (`[ ]` TODO, `[/]` DOING, `[x]` / `[X]` DONE, `[-]` CANCELLED) is the block's task state, on import as when typed, pasted or saved from the buffer, and export writes the same checkbox (a state outside that alphabet, such as a custom `WAITING`, is a `todo_state::` line).
  A Logseq or Org import alone also reads Logseq and Org task syntax: a keyword at the start of the bullet (`TODO`, `LATER`, `WAIT`, `WAITING` → TODO; `DOING`, `NOW`, `IN-PROGRESS`, `STARTED` → DOING; `DONE`; `CANCEL`, `CANCELED`, `CANCELLED` → CANCELLED), a priority cookie after it (`[#A]`, `[#B]`, `[#C]` → the first, second and third priority level), and `SCHEDULED: <2026-10-01 Thu>` / `DEADLINE: <…>` lines under the bullet → the scheduled and due dates, with a repeater the repeat rule can express (`+1w`, `++1d`, `.+1m`) → `repeat`; the day name in any language (`Thu`, `jeu.`, `周四`) and a time are skipped, and a warning period or delay (`-3d`, `--3d`) is dropped with a warning while the date stays.
  A planning line that cannot be read in full stays text and is counted in the warnings, as does a second line whose repeater is not the block's; a keyword with no `<` timestamp after it (`DEADLINE: when we're ready`) is prose.
  Typed, pasted, in Edit as Markdown or in a Markdown file, `TODO`, `[#A]` and a planning line stay text, and an export writes them as the text they are.
  On a task line, one with a checkbox, the Obsidian Tasks fields at the end of its first line, before any `^anchor`, are read on every surface, imported, pasted, saved from Edit as Markdown or appended by an agent: `📅 2026-10-05` → the due date, `⏳ 2026-10-01` → the scheduled date, `🔺` or `⏫` → the first priority level, `🔼` the second, `🔽` or `⏬` the third, `🔁 every day`, `every 2 weeks` and the like (days, weeks, months, years) → `repeat` (`+1d`, `+2w`), with `when done` → the `.+` form, and on a done task `✅ 2026-10-03` → its completion date.
  Any other signifier (`🛫`, `➕`, a recurrence the rule cannot express, `✅` on a task not done) and one whose value does not parse stay text and are counted in the warnings; off a task line every signifier is text.
  Every surface also writes them (#6277 D3): a checkbox task's export, copy, Edit as Markdown buffer and agent read put its priority level (`⏫`, `🔼`, `🔽`), its rule (`🔁 every week`, `… when done`), its scheduled and due dates and, done, its completion date at the end of its first line, before its `^anchor`, in that order, as the Tasks plugin writes them; a rule Tasks cannot express (`++1d`, `daily`) or one with a `repeat-until` or `repeat-count` stays `repeat*::` lines, a value no signifier reads back as (a priority outside the levels) stays its `key::` line, and a block with no checkbox keeps its `key::` lines.
  A task whose own text holds a signifier that would read as something else is written with a `\` before each of its signifiers, which every reader removes, so it reads back as the text it is.
- **Logseq bookkeeping:** in a page of a Logseq graph or an `.org` file only, a block's `id:: <uuid>` line is its anchor, so a `((uuid))` reference to it anywhere in the same file, or on a folder import in any file of the folder, becomes a reference to the imported block, and `{{embed ((uuid))}}` an embed of it; a `((uuid))` to a block of no file imported with it is stripped and counted in the warnings.
  `collapsed:: true` folds the block on the device that imported it (collapse is a per-device layout), `heading:: true` makes the block a heading one level below its outline level, as Logseq shows it (`heading:: 2` an h2), and a `:LOGBOOK:` clock drawer is dropped, counted in one warning.
  None of these lines stays a property.
  On any file import, Logseq's image size map (`![a](pic.png){:width 300}`, `{:height 53, :width 42}`) becomes its alt's size (`![a|300](pic.png)`, `|42x53`), for an attached or a remote image alike.
- **Logseq queries** (#6754): in a page of a Logseq graph, a block whose first line is one `{{query …}}` simple query (a bullet, or an unindented line), outside a code fence, becomes a query block ([SEARCH.md](../SEARCH.md#filter-syntax)) when every clause has a filter, and otherwise stays as a code block (`logseq-query`) opening with `Logseq query, not translated:` and holding the macro as written, all counted in one warning.
  `(task …)` and `(todo …)` read as `state:` (the keywords fold as a task import folds them), `(priority A)` as `priority:1` (`B`, `C`: `2`, `3`), `(page-tags x)` as `tag:#x`, `[[x]]` as `under:#x` only when the graph makes `x` a tag (a `#x`, `#[[x]]` or `tags::` item in any of its files; `under:` sees an inline `#x`, which an import stores as a reference, and a block that only links `[[x]]` is not matched), `(property k v)` and `(page-property k v)` as `prop:k=v`, `(page x)` as the page of exactly that title, `"text"` as a phrase, `(and …)` as the filters side by side, `(or …)` as `OR` and `(not …)` of a task, priority, page or property as its `not-` form (De Morgan through `and` and `or`).
  The search cannot hold `under:` and `tag:` in one AND run, so a `[[x]]` and-ed with a `(page-tags y)` is kept too (in different `or` branches they may sit together).
  A query with no equivalent is kept: `(between …)` (Logseq reads the journal day, which no filter does), a `[[page]]` that is no tag, `(not [[x]])`, `(namespace …)`, `(sort-by …)`, `(sample …)`, a property that is a native column (`priority`, `due-date`) or valued by a page, a title with a glob character, and two clauses of one `and` that the search would OR (two `(task …)`, two `(page …)`).
  A macro within other text, and `query-table::`-style result options, are left as they are.
  Advanced queries (`#+BEGIN_QUERY`) are not macros and stay text.
- **Logseq and Org blocks:** in a page of a Logseq graph or an `.org` file, a `#+BEGIN_X` … `#+END_X` block inside a block's text, outside a code fence, is read when X is one of Logseq's admonitions (`NOTE`, `TIP`, `IMPORTANT`, `CAUTION`, `WARNING`, `PINNED`), as a `> [!X]` callout of its lines, or `QUOTE`, as a `>` quote of them; the keyword and the kind are read ignoring case, as Org reads them.
  Any other kind (`SRC`, `EXAMPLE`, a custom one) and a block with no `#+END_X` stay text as written.
- **Highlight and math from other tools** (#6033): an Obsidian coloured highlight (`==🔴x==`) is Agaric's own form and keeps its colour (#6759); Logseq's `^^x^^` highlight is stored as `==x==`, LaTeX's `\(x\)` as `$x$`, and GitHub's ```` ```math ```` fence as a `$$` block.
  A `\[x\]` is math only when its text holds a LaTeX command (`\frac`, `\alpha`): a `$$` block when it is the whole block, else `$x$`; Logseq's `\[x^2\]` and the bracketed text `[x]` stay text.
  Code, the name or label of a `[[…]]` link and an escaped form (`\^^`, `\\(`) stay as written.
  A paste, every MCP content write and *Edit as Markdown* (each block the save changes or creates) read them the same way.
  Outside math, a link's address and an image's alt, the editor writes none of these forms: it stores a literal `^^` that could pair as `\^\^`.
  Text stored before that escape existed reads its `^^` pair as Logseq's highlight, and a code block of language `math` reads as math, once a paste or an *Edit as Markdown* save writes the block again.
  An earlier import stored `\(x\)` as written, which the editor shows and saves as `(x)`: a block edited since has lost the math (re-import the file to get it back), and one never edited converts with the rest.
- **Obsidian comments** (#6751): a block that is one `%%…%%` comment, on one line or across lines, is stored as a `> [!comment]` callout of its text, on import as when pasted, saved from *Edit as Markdown* or written by an agent; Obsidian hides it, Agaric keeps it marked as an aside in the quietest callout style.
  A comment inside a sentence (`text %%aside%% more`) stays text with its markers, since a callout is a block, and one import warning counts those; a comment pasted into a block's text stays text too.
  A comment holding a blank line is read as its paragraphs, none of them a whole comment, so it stays text.
  Code keeps it.
  Export writes the callout as `> [!comment]`, as every callout, not back as `%%…%%`, so a re-import, the mirror, *Edit as Markdown* and a copy read it back as the same block: between `%%` markers its lines would be read as Markdown again, a blank line ending the block and a line opening with `-` a list item.
  Obsidian shows it as a callout rather than hiding it.
- **Logseq graph folder:** a folder holding `logseq/config.edn`, or both `pages/` and `journals/`, is read as a Logseq graph.
  A page is titled by its file name alone, never its folder: `___` is a namespace `/` (`a___b.md` is `a/b`; in the legacy file-name format, a config without `:file/name-format :triple-lowbar`, a `.` is), and every `%XX` is decoded (`What%3F.md` is `What?`); a leading `title::` line names the page instead.
  A journal whose file name is a day in the config's `:journal/file-name-format` (default `yyyy_MM_dd`) is that day's journal page, `YYYY-MM-DD`, and a `[[link]]` outside a code fence that names it by its title in `:journal/page-title-format` (an older graph's `:date-formatter`; default `MMM do, yyyy`: `[[Oct 21st, 2026]]`) links that page; a title format date-fns cannot write leaves those links as written, with a warning in the app log.
  The graph's `logseq/` folder (config, `bak/` and `version-files/` copies) is not imported.
  A Markdown page under `pages/` whose title (its `title::`, else its file name) the graph makes a tag, by a `#x`, `#[[x]]` or `tags::` item in any of its files, is that tag's page (#6755): `pages/project.md` with a `#project` anywhere in the graph imports as `Tag/project`, the notes the tag shows, and `a___b.md` with a `#a/b` as `Tag/a/b`; the graph's `[[project]]` links, in any file and in a property value, link `Tag/project`, but a `#[[project]]` stays the tag and a `tags::` or `alias::` item stays a name, and a `(page project)` query asks for `Tag/project`.
  A page the graph does not make a tag keeps its title, and so does an Org page (`pages/project.org`), whose `#+TITLE` is read only as it converts.
  No other tool-specific syntax is interpreted, apart from a Notion export's below.
- **A page under `Tag/` brings its tag** (#6755): a page an import makes titled `Tag/x`, from a file of any format (a Markdown, Org, Logseq or Notion file, a folder's note, an Evernote note of a file `Tag.enex`, a Joplin note of a notebook `Tag`), from a `[[Tag/x]]` link that names no page, from a ref value naming a note of the folder, or from a bibliography entry, also makes the tag `x` of the space in the same transaction, so the tag's page never lands without its tag; where the space has the tag `x` (in any case), the page is its page.
  Typing, a paste, *Edit as Markdown* and an agent's write make a `[[Tag/x]]` link's page the same way ([tags-and-links.md](tags-and-links.md)).
  A name a new tag cannot take, one holding whitespace, is dashed: `Tag/deep work.md` imports as the page `Tag/deep-work` with the tag `deep-work`, and a warning says so, unless the space already has a page `Tag/deep work` or a tag `deep work` from before the rule, whose title is kept.
  A file whose title names an existing page `Tag/x` updates it in place, as below, bringing back its tag if it was deleted; the pages the import lists before it runs name it under the title it imports as (`Tag/deep-work`).
- Imports land in the **active space**.
  To import into a specific space, switch first.
  The one exception is a whole-vault pick, below.
- **Whole-vault restore** (#6554): a folder pick of an unzipped *Export all spaces* ZIP, a folder whose every top-level entry but `.agaric/` and hidden files such as `.DS_Store` is a folder holding its own `.agaric/space.json`, restores each space.
  One confirmation lists the spaces first, each marked as imported into (a live space of exactly that name exists) or created; declining writes nothing.
  Each space folder then imports into its space as a pick of that folder alone would, its definitions and recorded titles first, so a space of the same name is imported into, not duplicated (two exported spaces that share a name go to two spaces), and its pages a file's title names are updated after the usual question, which names the space and is asked for every space before any page is written; declining one cancels the whole restore, and the spaces already created stay, empty.
  The active space stays as it is, and one summary covers every space, with no page to view.
  A space that cannot be created is a failure in the summary; the others still import.
  History, block ids and the Trash are not restored.
  Any other folder, a single space's export among them, imports into the active space as before; so does the Obsidian vault button's pick, which shares the folder import.
- **Re-import** (#6277 decision 7, G5): a Markdown file, a folder's note, an Evernote or Joplin note, or a Logseq or Org file, whose title names a page of the space with content updates that page in place, as an *Edit as Markdown* save of the file does: a line whose `^id` anchor names one of the page's blocks, or that pairs with one by its text, updates that block, a new line adds a block, and a block the file no longer holds goes to the Trash.
  First the file is read as an import reads it: a link to another note of a folder is that note's page, a file it names that the page already holds (the same name and bytes, as an export's `assets/<id>/<name>` is) is that attachment, its `attachments::` lines and front matter name the files of a block and of the page, an Obsidian `^name` marker comes out of its block's text and the file's `#^name` links become refs to that block, and its `template:` front matter sets the page's template flag, or clears it when `false` (a file without the key leaves the flag as it is); a file the page does not hold yet is attached as an import attaches it.
  A Logseq or Org file is read as an outline, as on import, and its blocks are written as the page's buffer writes them before they pair: a `((uuid))` ref or an Org `id:` link to one of its blocks becomes a ref to the block its line pairs with, and the blocks its `collapsed::` lines fold are folded again.
  Before it runs, the import lists the pages it will update and asks to go on.
  Importing the same file again, or an export of the space folder-picked back into it, changes nothing (but for a Logseq `{:width 300}` image size, which an import takes out of a block's text and a save leaves in it), and Undo on the page reverts its update in one step.
  An update past the undo cap, or one a save refuses (a property value its definition refuses), fails that file.
  A file whose title names a page an earlier file of the same import created or updated becomes a new page `Title (2)`, with a warning, so two notes called "Meeting" stay two pages.

### Evernote (`.enex`)

Each note becomes a page titled by its file name and title, as a Joplin note is by its notebook path, since an ENEX export carries no notebook: `Work.enex`'s note `Meeting` is the page `Work/Meeting`, so two files' `Meeting`s stay two pages.
A `/` or `\` in the file name or title is kept as a look-alike (`∕`, `⧵`) so each stays one level rather than a namespace (`TCP/IP` is the page `Work/TCP∕IP`).
The note goes through the same import as a Markdown file, so a `#word` in its text becomes a tag and a checkbox item a task.
Its tags become the page's tags, whole (`C++`, `2024`; a name holding a space, `Multi Word`, as `Multi-Word`, with a warning); its created and updated dates and a web clip's source URL become the page properties `created`, `updated` and `source-url`, beside `source: evernote`.
The body keeps headings, lists, links, emphasis, strikethrough, horizontal rules, code, code blocks with their indentation, checkboxes as task states and tables (a table with no header row takes its first row as the header; a merged cell stays one cell, so the cells after it shift left; a list or a nested table is flattened into its cell), and an encrypted block becomes a warning callout.
Evernote tasks become task blocks where their task group stood, in Evernote's order (a task whose group the body lacks goes after the body): TODO or DONE as Evernote had it, its due date as the task's due date and its reminder as its scheduled date, each the day in the task's own time zone (else local time).
A note with an older note reminder opens with a task block named after the note: DONE once the reminder is done, its reminder time (the day in local time) as the due date.
An embedded image, PDF, text file, audio file (MP3, M4A, AAC, WAV, Ogg, Opus, WebM, FLAC) or archive (ZIP, tar) becomes an attachment, a space or parenthesis in its file name replaced by `_`; an image shows inline and any other file as a link to it.
An export carries no note IDs, so a link to another note (`evernote:///view/…`) becomes a link to that note's page (`[[Work/Meeting|Meeting]]`) when its text is the title of a note in the same file, matched as page names are (ignoring case); any other stays an Evernote link, and one import warning counts them all.
Not imported: Office, video and other attachment types (each rejected with a warning), a task's flag and recurrence, the other note attributes (author, location), and styling such as highlight, colour and underline.

The Import button shows a per-block progress count while a file imports, then a count-only summary (page title, blocks created, properties set, and a `N warning(s)` count).
It does not show per-file detail or which file produced a given warning.

### Joplin (`.jex`)

Each note becomes a page titled by its notebook path and title (`Projects/Roadmap/Note`), and a `/` or `\` inside one notebook or note title is kept as a look-alike (`∕`, `⧵`) rather than a namespace level (a notebook `A/B` is the one level `A∕B`); a link to the note names the same title.
It goes through the same import as a Markdown file.
An HTML note (a web clip) is converted to Markdown first, as an Evernote body is.
Its tags become the page's tags, whole (`C++`, `2024`; a name holding a space, `Multi Word`, as `Multi-Word`, with a warning); its created and updated dates become the page properties `created` and `updated`, beside `source: joplin`.
A to-do opens with a task block named after the note: TODO or DONE as Joplin had it, and its due date (the day in local time) as the task's due date.
An embedded or linked image, PDF, text file, audio file (MP3, M4A, AAC, WAV, Ogg, Opus, WebM, FLAC) or archive (ZIP, tar) becomes an attachment, a space or parenthesis in its name replaced by `_`; an embedded image shows inline and a linked or any other file as a link to it, and Office, video and other types are each rejected with a warning.
A link to another note becomes a `[[Notebook/Title|label]]` link, from `:/id` and `joplin://id`; an `#anchor` on it is dropped.
Not imported: a reference-style link (`[label]: :/id`) or an HTML `<a href=":/id">` in a Markdown note, which stays a Joplin link; encrypted items, skipped and counted; a note's location, author and source URL, and an image's size.

### Notion export

Unzip Notion's *Markdown & CSV* export and pick the folder.
A folder whose `.md` files mostly end in Notion's 32-hex page id (`Plan 0123…cdef.md`) is read as a Notion export; any other folder is untouched.

- **Kept:** each page, titled without the id, folders too (`Export/Plan/Sub`); links between pages (`[Sub](Plan%20<id>/Sub%20<id>.md)`), which name the pages they import as; a database row's `Key: value` lines under the title as page properties, the key lowercased with `-` for spaces and accents dropped (`Due date` is `due-date`, and `Tags` the page's tags), unless a key is reserved by the app (`Space`, `Template`, `Created at`) or has no Latin letter or digit left (`状態`), when the lines stay text; an `<aside>` as a `> [!note]` callout; a `<details>` toggle as a callout titled by its `<summary>`, open, since Agaric has no toggle.
  Code blocks stay as written.
- **Dropped:** the database tables (`.csv`), skipped and counted in one warning; each row is also a page of the export and imports with its properties.
  A property value its definition refuses (a `Status: In progress` against the built-in `status` select) is skipped with a warning, as front matter is.

### Org (`.org`)

- **Kept:** each headline as a block nested by its stars, with the task syntax a Logseq or Org import reads (`TODO`, `DONE` and the other keywords, `[#A]`, `SCHEDULED:` / `DEADLINE:`); the keywords a `#+TODO`, `#+SEQ_TODO` or `#+TYP_TODO` line declares, as a task in Agaric's fixed states: a keyword the import already reads keeps its state (`NOW` is DOING, `CANCELED` CANCELLED), and any other (`NEXT`, `HOLD`) is TODO before the `|` and DONE after it, the last keyword being the done one when there is no `|`; `#+FILETAGS` as the page's tags and a headline's `:tags:` as its block's; a `:PROPERTIES:` drawer as the headline's properties, and one before the first headline as the page's (a drawer with no `:END:` stays text, as does a page property the app reserves, such as `:Space:`); `#+TITLE` as the page title, else the file name (a `/` or `\` in a `#+TITLE` kept as a look-alike, `∕` or `⧵`, not a namespace); `[[url][desc]]` as a link, `[[Page][desc]]` as a labelled page link, `[[file:other.org][desc]]` as a link to the page `other.org` imports as (on a folder import, by its `#+TITLE` when it is a file of the folder, else by its file name), and `[[file:pic.png]]` as an embedded image; an `[[id:…]]` link, with or without a description, as a reference to the headline of the pick whose drawer holds that `:ID:` (a uuid, as Org writes it; the description is dropped) or as a link to the page whose file-level drawer holds it; source and example blocks as code blocks; quote blocks and Logseq's admonitions (`#+begin_note`, `#+begin_tip`, …) as quotes and callouts, as a Logseq or Org import reads them; tables, other `#+BEGIN_` blocks and other `#+KEYWORD:` lines as text.
- **Dropped:** `# comment` lines and `CLOSED:` stamps.
  Not read, so left as text: Org emphasis (`*bold*`, `/italic/`, `=code=`), and a link to a heading (`[[*Budget]]`), a custom id (`[[#custom-id]]`) or an id no file of the pick holds, which links no page.
  There is no `.org` export.

### Bibliography import (BibTeX / CSL-JSON)

*Import bibliography* in Settings → Data accepts `.bib` (BibTeX) and `.json` (CSL-JSON) files.
Each entry becomes a **reference page** in the active space:

- **Page title** is the citation display name — `{first-author family name} {year}` (e.g. "Smith 2024"; a braced BibTeX name like `{World Health Organization}` or a CSL `literal` name counts whole), falling back to the citation key; title collisions get the citation key appended.
- **Typed properties** per entry: `citation-key`, `title` (the paper title), `authors` (a list of text, one item per author; under a key you declared to hold one value, or one left undeclared below, one text joined by "; "), `year` (number), `doi`, `url`, `journal`, `abstract`, `reference-type`.
  Those types are a *preference*, not a guarantee — **the vault's existing shape for a key always wins, declared or not**, and the import coerces its own values to that shape instead:
  - A key you have already **declared** (Settings → Properties) keeps your declaration; the imported values coerce to it.
  - A key you have **values under but never declared** stays undeclared — declaring it would constrain that key on every block in the vault, not just the imported pages, and there is no clean way back once values exist.
    The imported values are stored as text, like any undeclared key's.
  - Only a key that is both undeclared and unused anywhere in the vault gets the type above.
  - Every skipped declaration is reported in the import summary's `warnings` (counted as `N warning(s)`), naming the key and why.
- **Re-import is idempotent:** entries whose `citation-key` (or, as a fallback, non-empty `doi`) already exists in the space are skipped and counted.
- **BibTeX is a documented subset** (`src-tauri/agaric-engine/src/bibliography.rs`): brace-bodied entries with `{…}` / `"…"` / bare-integer values; `@comment` / `@preamble` / `@string` are skipped with a warning (no macro expansion, no `#` concatenation); `journal` falls back to biblatex `journaltitle`, then `booktitle`, and `year` to the leading four-digit year of `date`; LaTeX decoding covers only the common escapes, dashes, `~` (a space), case-protection braces (dropped), and the accent commands (`\'e`, `\v{c}`, `\'{\i}`, …) — anything else stays literal with a per-entry warning.
  Unbalanced braces or an unterminated quote fail the import with the entry's line number.
- Authors and journals land as text, not linkable `ref` pages; a live citation picker is a possible follow-up.

## Export

### Per-page export

In the **PageHeaderMenu** kebab → *Export* → *Copy as Markdown* (or `Ctrl+Shift+E`) copies it to the clipboard.
*Save as Markdown file*, beside it, saves the same text as `<title>.md` to Downloads, each character a file name cannot hold (`/` included) made `_` and a long title cut short.

Every file save in the app (this one, the exports below, the bug-report ZIP, a diagram's SVG, an attachment) goes through `saveBlob` (`src/lib/attachment-utils.ts`).
On Linux and Windows the webview downloads the file.
On macOS, where WKWebView cancels a download the app registers no handler for, and on Android, whose WebView handles no `blob:` download, the `save_to_downloads` command writes it into Downloads, numbering a taken name (`notes (1).md`) rather than overwriting: on macOS straight to the folder, on Android through `MediaStore.Downloads` (#6546), where the Files app shows it.
Android has no download UI of its own, so there the save toasts the name the file was saved under, and the caller adds no success toast of its own.
The success toast follows the save.
Not yet run on a Mac: the check is on #6514 (#6652).

- Emits the page's content as Markdown, laid out as the *Edit as Markdown* buffer is (a plain block a paragraph, a list block its marker, a task `- [ ]`, a plain child a `+` item), but for a first block opening with a `#` heading, also a `+` item, which an import would otherwise take for the title, so a Markdown import reads it back as the page's blocks; a block ends in its `^id` only when something addresses it (below) or it leaves a code fence open, whose end that line marks.
- A YAML front-matter block opens the file, where Obsidian and GitHub read it, and carries the page's properties (todo state, dates, tags, custom properties, and `template` on a template page, so a re-import is a template again); the `# Title` line follows it.
  Each block's properties follow the block as `key:: value` lines, a repeating task's rule (`repeat`, `repeat-until`, `repeat-count`) included, so a re-import keeps it repeating, and a value with a line break or surrounding spaces is written quoted, so it reads back whole.
  A ref-typed value is written as a link to its page, `owner: "[[Title]]"` in the front matter and `owner:: [[Title]]` on a block's line, and as its target's id when that is not a live page.
  A list (#6741) is a YAML list in the front matter, `authors: ["Smith, John", "Doe, Jane"]`, and one `authors:: "Smith, John", "Doe, Jane"` line on a block, which imports back as that list under a key that holds one.
  A date and time (#6758) is written in local time with its offset, `start:: 2026-11-14T09:30+01:00`, so it names the same moment wherever it is read; it imports back as that moment under a key the space declares Date & time ([properties.md](properties.md#date-and-time)).
- Inline `[[links]]` and `#tags` are written as their textual equivalents (`[[Title|label]]` for a labelled link), and both round-trip: re-importing the file resolves them back into page references and tags.
  A tag whose bare form would not read back as the same tag (`C++`, `v1.2`, `Q&A`, `42`, a name with spaces, or one written after anything but whitespace, as in `[#work]` or `(#work)`) is written as `#[[name]]`; a name with spaces re-imports as that tag where the space has it, else dashed, with a warning.
- A block reference is written as an Obsidian link: to a heading whose text no other heading of its page shares and holds no link or markup syntax or `:`, and that no ref-typed property value or attachment addresses, by that text (`[[Page#Heading]]`), else as a block link (`[[Page#^id]]`, `[[#^id]]` on its own page); an embed block as an Obsidian embed (`![[Page]]`, `![[Page#Heading]]`, `![[Page#^id]]`, `![[#^id]]`); *Edit as Markdown*, block copy and the Markdown mirror write them so too wherever the link reads back as the same page or block, a block copy naming the page of a reference to its own page (`[[Page#^id]]`), and keep the id (`((id))`) where it would not, as for a block of another space or a deleted one.
  An embed among other text, or of a page whose title would read as a file name (`paper.pdf`), stays `{{embed [[Page]]}}`.
  A block that a reference or embed from any page, a ref-typed property value or an attachment addresses ends in its `^id`, so a folder import of the export restores block references and embeds rather than page links; a heading every reference names by its text does not, as Obsidian puts block ids on paragraphs and list items, not headings, and the import finds it by its text.

*Edit as Markdown*, in the same kebab's Edit group, edits the page as its source buffer, line by line: a plain block as its own paragraph, a `-` or `1.` marker only on a bulleted or numbered block, `- [ ]` / `- [x]` tasks, each block's id carried out of sight by the line it starts on, children indented under their parent's text, `key:: value` property lines, the page's own properties, aliases and tags as the export's front matter, and no title or attachment lines (see [editor.md](editor.md#edit-as-markdown)).
Block copy writes the blocks in the buffer's format and a paste reads text the same way, so a copy pastes back as the blocks it was: as a Markdown file import does, a paste reads `- x` and `* x` as bulleted blocks, `1. x` as a numbered one, `+ x` as a plain one and `- [ ] x` as a task.
A paste is no page, so text that opens with front matter, as a *Copy as Markdown* copy does, pastes without it, with a warning, and the copy's `# Title` line is a heading block; a `---` anywhere else, or one no `---` line closes, is text.
*Duplicate*, a new day's copy of the journal template, and the MCP tools' page reads and writes use the same format.
Either way a copy keeps its list style, task state, properties (a value with a line break included, written quoted as the buffer writes it), repeat rule and nesting, and a multi-line block stays one block; a task that also holds a hidden list style is copied as a task without it.
A pasted property line reads as an import reads one: a value its definition refuses stays text in the pasted block, and a warning toast names it.

### Export-as-ZIP (Settings → Data)

Two rows: **Export this space** and **Export all spaces** (the whole vault, one top-level folder per space, with same-named spaces disambiguated).

- One Markdown file per page, with the namespace hierarchy mirrored as folders.
  The path names the page, so the file has no `# Title` line.
- Each file carries the same YAML front-matter as per-page export.
- Attachments — inline images and block-scoped files alike — are written into an `assets/` folder, each at `assets/<id>/<name>`, and the Markdown links are rewritten to relative paths, so they resolve in other tools, and a folder import of the unzipped export attaches them again under their own names.
  A file a block's text does not link is written as an `attachments::` line under that block, and a page's own as `attachments:` in its front matter; a folder import attaches each to that block or page again, rather than making a block of it.
- A folder import of the unzipped export keeps a template page a template, a done task's completion date, and each file on its block or page (#6277 G3).
- What a file cannot carry goes in the space's `.agaric/space.json`: the space's property definitions (key, type, options, and whether it holds several values), and the title of each page whose file name could not spell it (`a:b` is filed as `a_b.md`; a duplicate title gets a suffix).
  *Export this space* writes it only when there is either; *Export all spaces* writes one in every space folder, also naming the space, which is how a pick of the whole unzipped ZIP restores each space (above).
  A folder import of the unzipped space folder reads it first: it creates each definition the space lacks before any page imports, so number, date, select and ref values come back typed, and titles those files as recorded.
  A definition it cannot create is a warning in the import summary.
- A folder import makes no page of a file under `.agaric/`.
- If any page or attachment couldn't be exported, the ZIP gains an `.agaric/export-report.txt` listing exactly what was skipped, and the toast says so rather than reporting a clean success.

### Markdown mirror (Settings → Data)

Off by default, desktop only, and set per device: *Choose folder…* turns it on and *Turn off* stops it.
On a phone the card stays and says the mirror runs in the desktop app only, with no folder picker.

The mirror aims to keep a folder Obsidian can open: its files are Markdown as Obsidian reads it.
Logseq graphs, like Evernote, Joplin and Org files, are import-only: they come in through the importer above, and the mirror does not write or read them in their own form.

- Every page in every space is written as a `.md` file under the chosen folder, one folder per space with the namespace hierarchy as subfolders, and kept up to date as pages change.
- Each file holds the page's front matter, then its blocks, as *Edit as Markdown* writes them, with a block id only on a block that a reference, an embed, a ref-typed property or an attachment addresses.
- *Read changes back* is chosen with the folder (on by default), can be changed later, and stays as it was after *Turn off*.
  A folder chosen again that changed while the mirror was off, or was in another folder, is mirrored with it off; when it was on, Agaric asks at once whether to read those files in, as below.
  Off, Agaric still writes every page and still never overwrites a file changed elsewhere, but no outside edit, new file, rename or move reaches Agaric: a folder kept as a git repository or a synced backup can be rolled back without the old text coming back in as new edits.
  Turning it on again while files have changed asks first, listing them by what reading them in does: *Edited* (read into their pages), *New* (each a new page, or the new place of a moved file) and *Gone* (their pages move to the Trash, unless the file was moved); only *Read them in* reads them, and only those listed, each as it was listed: a file that changes while the question is open, or one listed as edited that is deleted since, is asked about again.
- *Spaces mirrored* lists every space with a switch, all on by default, and a new space is mirrored.
  A space turned off is no longer written or read: its files Agaric wrote unchanged are removed from the folder, and a file changed elsewhere stays, listed.
  A new file in its folder is left alone, and so is a file moved into it from a mirrored space, whose page stays where it was and is listed under *Could not be written or read*.
- *Copy attachments into the folder* (off by default) copies each image and file a page links into `assets/<id>/<name>` in its space's folder, as the export lays them out, and the page links the copy by a relative path, so the folder reads on its own in another Markdown editor.
  A link to a copy reads back as the attachment's.
  A copy no page links is removed, and turning it off removes the copies and links the attachments again.
  A copy you change in the folder is never written over or removed: the page goes on linking it, and Settings lists it under *Changed outside Agaric; not read in yet*.
- The folder must be empty or one this device's mirror created; hidden files, such as a `.git` folder or `.DS_Store`, do not count.
  A folder another device mirrors to, a non-empty folder Agaric did not create, and the app's own data folder are refused, with the reason shown and the way out: choose an empty folder, since each device mirrors to a folder of its own.
- *Open a folder of notes…* keeps an Obsidian vault or a folder of Markdown files where it is (#6540).
  The folder is picked once; its notes are imported into a new space named after it, as the folder import reads them, then a preview lists, file by file, the lines Agaric would write in its own form once their block is changed in Agaric, and the files it leaves alone (attachments, other formats, notes the import did not take).
  Confirmed, the folder becomes that space's mirror folder in place: no file is rewritten, moved or added, and nothing is written for a page until it changes.
  A block changed in Agaric rewrites only its own lines; a page renamed in Agaric renames its file in its own folder, moving it only when the part of the title before its last `/` changes; a page deleted in Agaric sends its file to the system trash; a file edited, renamed or deleted outside Agaric is read as in a space's folder, and many changed at once ask first.
  Only that space is mirrored there, and attachments are not copied in.
  *Turn off*, or choosing another folder, gives the folder back as it was, its `.agaric-mirror` marker removed.
  A Logseq graph is refused with a pointer to the importer.
  Declining the preview leaves the notes in their new space and the folder unmirrored.
- A file edited outside Agaric is read back into its page once it stops changing (two reads two seconds apart agree), as an *Edit as Markdown* save over a page that changed meanwhile: what Agaric changed since the file was last written is kept, and a block both sides changed is kept twice, with a warning.
  One Undo on the page reverts it.
  Until it is read, Settings lists it under *Changed outside Agaric; not read in yet*.
- A line the file edit leaves without its block id is matched to its block by its text, so a line edited in place or moved keeps its block; a line matching none is a new block, and a block whose line is gone goes to the Trash.
- The file keeps its own form: Agaric writes back only to add or drop the id of a block something refers to, and a later edit in Agaric rewrites only the lines of the blocks it changed, so `*` bullets, `1)` numbers, indents and front matter keys in their own order, written elsewhere, stay.
  So does a block, or front matter, that Agaric reads as other text than it would write, until that block is changed in Agaric, or until the file is edited outside Agaric and read back, which reads every block of it as Agaric reads it.
  A page renamed or moved in Agaric takes its file's lines to the new path.
- A new `.md` file in a space's folder is read onto a new page of that space once it stops changing, titled by its path below the space's folder (`Projects/Plan.md` is `Projects/Plan`); one Undo removes the page again.
  A file whose title the space already holds is not read, and neither is one whose name starts with a dot.
  On a disk that ignores case and Unicode spelling in names (macOS, Windows), a page's file renamed by case alone, or saved under another spelling of its name as some macOS apps save names, is still that page's file: the page keeps its title.
  A file outside every space's folder, in the mirror folder itself or in a folder that is no space's, is not read either, and Settings lists it under *Could not be written or read*.
- A file renamed outside Agaric renames its page, and one moved into another space's folder moves its page to that space, keeping its blocks; one Undo puts the page back.
  Agaric finds the page by the file's text, when it is what Agaric last wrote, or by the block ids it carries; a file renamed and edited in one save, on a page with no block ids, is read as a new page.
  A move the page cannot make, because the space already has a page of that title or would lose a property, is not made: the file is left where it is and listed under *Could not be written or read*, the page keeps its title and space, and its old file is not written again, so the page still has one file.
  Rename the file once more to a place the page can take, and it is read as that rename.
  A file moved out of every space's folder is held the same way: its page keeps its title and space and is not trashed, and the file is listed until it is moved back into a space's folder.
  A file deleted outside Agaric moves its page to the Trash, from where Restore brings the page and its file back until the Trash deletes it for good (`TOMBSTONE_RETENTION_DAYS`); Undo on that page does too, while it is open.
  A few seconds pass first, in case the file turns up renamed.
- A page trashed, renamed or moved, or created from the folder is said in one toast, which names the file or, while it is up, counts the pages by what happened to them; when a page was trashed, it stays until closed, and its *Open Trash* button opens the Trash.
  An edit read in raises none unless it was read with a warning.
  The Settings card reads its lists again each time a file is read in; a pass that only writes, or holds reading back, sends nothing, so those show the next time the card opens.
- Many files of one space changed or deleted outside Agaric at once (a subfolder removed, a checkout, a replace across files) are not read in unasked: Agaric reads nothing back, *Read changes back* shows off, and the space's folder is listed under *Could not be written or read* with the reason and a *Show the setting* button.
  A toast says so, stays until closed, and its button opens Settings › Data, where the files are listed.
  Turning the switch on lists the files and asks, as above, and *Read them in* reads them; putting the files back as they were turns it on again by itself.
  Pages whose files did not change are still written meanwhile.
  Quitting Agaric before answering asks again at the next start.
  Renaming a note in Obsidian rewrites every file that links to it, so a well-linked note asks too; turn off *Ask before reading in many changes* to read such changes in unasked, which also ends a question already shown.
- The mirror never empties the vault: while the folder is missing, its marker is gone, or it holds nothing but its marker (an unmounted drive, a folder emptied by hand), it pauses, writing and reading nothing, and Settings says why.
  A folder whose `.agaric-mirror` marker is gone resumes once the file is put back; one whose marker names another device, as when two devices mirror to one synced folder, does not resume: choose an empty folder for this device.
  It pauses the same way after a [daily snapshot is restored](#daily-snapshot-settings--data), until its folder is chosen again, and reading back is turned off: a file that differs from its page is then left as it is and listed, and none is removed (#6744).
  Choosing a folder that holds nothing but its marker again is the way out: every page is written there as new, and none is trashed.
  A space whose folder is gone keeps its pages, which are written again.
  With *Read changes back* off, a deleted or renamed file is left as it is and listed among the files that changed, and is read in as that delete or rename when reading back is turned on.
- The mirror never rolls the folder back: when the vault is older than the folder, as after a restore from a backup or a new start with the same data folder, it pauses, writing and reading nothing, and Settings says why.
  Choosing the folder again is the way out: every page of the vault is written there as new, no file is removed, nor the copy of an attachment the vault lacks, and a file that differs from its page is left as it is and listed under *Changed outside Agaric; not read in yet* until it is moved away or made the page's text.
  A file no page of the vault owns stays, and is read onto a new page only once you say so: choosing the folder again turns *Read changes back* off when the folder holds any file, and turning it on lists them first, as above.
- A file that is empty, not UTF-8 or cannot be opened, or whose edit is more than one undo can revert, is not read: the page is unchanged, and Settings lists the file under *Could not be written or read* until it changes.
  A file saved with CRLF line ends or a byte-order mark is read, and written back with LF and none.

### Daily snapshot (Settings → Data)

Agaric keeps its own copies of the database.
Each day, shortly after it starts (or after midnight in a session left open), it writes a snapshot beside the database in the data folder, named `notes.db.daily-<YYYY-MM-DD>`, and keeps the newest few (`MAX_KEPT_DAILY_SNAPSHOTS` in `src-tauri/src/db/daily_snapshot.rs`; fewer on Android, where storage is tighter), deleting the older ones.
Each is one complete database file holding everything saved up to that moment; attachments are not in it, they are files in the same folder.
A day when the disk has less free space than the database takes no snapshot, and the log says so.
A snapshot that cannot be written (a full or read-only disk) is logged, its partial file is removed, and the next day or the next launch tries again; Agaric runs either way.

The Data tab's *Daily snapshot* row says when the last one was taken; on desktop its *Open folder* button opens the data folder (#6554).
On Android the folder is private to the app.

**Restoring one (#6744).**
The row's *Restore…* lists the snapshots by when each was taken and, once you confirm, restarts Agaric.
As it starts, before it opens the database, it puts the chosen snapshot in place of your notes.
The notes it replaced are kept beside the database as `notes.db.pre-restore-<time>`, with their `-wal` and `-shm`, and the files attached since the snapshot are moved to `notes.db.pre-restore-<time>.attachments/`; both are deleted 30 days after the restore (`KEPT_FOR` in `src-tauri/src/db/snapshot_restore.rs`).
The device keeps the pairings it had when the snapshot was taken, and writes from then on under a new sync identity, so a paired device gives back, at its next sync, every edit this device had sent it since the snapshot, and sends the attachments it has again.
An edit or a file that had reached no other device is only in what was kept.

A snapshot that is gone or will not open when Agaric starts is not restored: Agaric starts with the notes as they were and shows no message, and the log (`logs/agaric.log` in the data folder) says why.
A restore that stops after the notes were moved aside ends in the *Agaric failed to start* dialog, and the next start finishes it.

The [Markdown mirror](#markdown-mirror-settings--data) pauses after a restore, because its folder may now hold newer files than the notes, and *Read changes back* is turned off.
Sync with your paired devices first, then choose the folder again to resume: a page a paired device gave back then matches its file, where its file read in before the sync would make a second page.
Resumed, the mirror writes each page to its file, leaves a file that differs from its page as it is and lists it, and removes none.
Turning *Read changes back* on again lists the files that would be read in and asks first.

**Do not put a snapshot back by hand on a device that has synced.**
Copying one over `notes.db` skips the new sync identity.
The paired devices then hold later edits of this device than the copy has, and what it writes next takes their place: its sync fails for good, or completes with no error while those edits are lost and what it writes after that can overwrite the paired devices' copy of them (#6524).
By hand is for a vault that will not start ([Troubleshooting](../TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open)), and what is safe there on a synced device is an export imported again ([Export-as-ZIP](#export-as-zip-settings--data)): it writes new blocks under the device's current identity.

The backups taken before an update changes the database (`notes.db.pre-migration-<time>`) sit in the same folder and are kept and deleted on their own.
When Agaric will not start, [Troubleshooting](../TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open) says where the folder is and how to open either kind.

## Pitfalls to know

- **The first edit of an imported block writes it in Agaric's spelling.**
  Opening and leaving a block changes nothing, but a block edited is saved as the editor writes Markdown: `_x_` as `*x*`, `* item` as `- item`, a `~~~` fence with backticks, `<url>` as the bare URL, a link or image title quoted `'…'` or `(…)` as `"…"`, and an ordered list's numbers counted on from its first (`5.` / `9.` as `5.` / `6.`).
  A link's and an image's title, and the number a list starts at, are kept (#6530).

- **Imports don't merge by ULID.**
  Two devices that each import the same Markdown set end up with two parallel pages.
  Sync converges them via CRDT, but the page titles will collide.
  Plan imports on one device, then sync.
- **Malformed YAML front-matter lines are skipped, not fatal.**
  A front-matter line that isn't a valid `key: value` scalar is ignored; the page and the rest of its front-matter still import.
  The skipped lines are surfaced (not silently swallowed) in the summary's warning count as `N frontmatter line(s) [...] ignored`, so there's no need to re-run the import.
  An array (`[a, "b, c"]`, or `- item` lines under a key) is imported as a list, item for item, under any key but `tags`, `aliases` and `attachments` (#6741); under a key declared to hold one value its items are joined with a comma and space into that value.
  Only a `{…}` mapping, or a `- item` under no key, is skipped, with a warning.
- **Export doesn't have to be per-space.**
  *Export all spaces* covers the whole vault in one ZIP — no need to switch spaces and export repeatedly — and a folder pick of it unzipped restores every space.
- **Export does not include device-local state** (drafts, recent-pages, sidebar width, keyboard customisations).
