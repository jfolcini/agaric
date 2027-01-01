<!-- markdownlint-disable MD060 -->
# Agaric Features

What a user can do with Agaric: one line per area, with the detail in the linked file, each readable on its own.
For the names of UI surfaces see [UI-MAP.md](UI-MAP.md); for the conventions behind the UI, [UX.md](UX.md).

## Feature catalog

| Area | What you can do | Detail |
| --- | --- | --- |
| **Journal & agenda** | Journal views over your dated blocks, from a single day to a continuous stream, with per-day task panels and an Agenda that also lists the future occurrences of repeating tasks. | [journal-and-agenda.md](features/journal-and-agenda.md) |
| **Quick Capture** | Jot a note into today's journal from anywhere: a system-wide hotkey on desktop, the bottom bar's button on a phone, Android's icon shortcuts, quick settings tile, share sheet and text selection menu, or an `agaric://capture` link. | [journal-and-agenda § Quick capture](features/journal-and-agenda.md#quick-capture) |
| **Reminders** | An OS notification for each open task on its due date, while the app runs; on Android while it is closed too. | [journal-and-agenda § Reminders](features/journal-and-agenda.md#reminders) |
| **Editor** | Block outliner with Markdown formatting, code, diagrams and math, folding and multi-select, plus Edit as Markdown (a whole page as one plain-text buffer) and Page mode (a page as one document); typing saves as you go, survives a crash, and merges with edits from your other devices. | [editor.md](features/editor.md) |
| **Canvas** | A page shown as a board of cards that pans and zooms, each card one of its blocks, moved, resized, styled and joined by connectors (by drag or from the keyboard), opened at a card from search or a link, with the page's outline a switch away. | [editor § Canvas](features/editor.md#canvas) |
| **Pickers & slash menu** | Inline pickers, each opened by typing a trigger character, for links, tags, block references, queries, properties and emoji, plus a slash menu for inserting structure and metadata. | [pickers-and-slash.md](features/pickers-and-slash.md) |
| **Keyboard** | Every action is reachable from the keyboard, with customisable shortcuts whose global ones follow Obsidian's. | [keyboard.md](features/keyboard.md) |
| **Properties** | Typed, per-space properties on any block, including built-in task and repeat keys, with definitions managed and bulk-edited in Settings. | [properties.md](features/properties.md) |
| **Tags & links** | Nested first-class tags with notes pages and boolean filters, rename-safe page and block links, a References section on each page, and live inline query blocks. | [tags-and-links.md](features/tags-and-links.md) |
| **Embeds** | A block's or page's subtree shown live on another page, read-only until you unlock one to edit its text in place. | [tags-and-links § Embeds](features/tags-and-links.md#embeds) |
| **Issue & PR status** | A link to a GitHub issue or pull request, or a GitLab issue or merge request, shows its current state beside it once its host is added in Settings › GitHub & GitLab. | [editor § Issue and pull-request status](features/editor.md#issue-and-pull-request-status) |
| **Spaces** | Separate contexts such as Personal and Work, each with its own journal, tabs and hotkey, between which pages move safely. | [spaces.md](features/spaces.md) |
| **Sync** | Sync your own devices peer-to-peer over local WiFi after pairing by QR code or passphrase, with automatic merging, quiet background sync and an optional internet fallback. | [sync.md](features/sync.md) |
| **Appearance** | The theme, the look (Spore print, Plain, Fly agaric or Foxfire), an accent colour, the note and code typefaces, interface zoom, headings that scale with the text size, right-to-left text, printing a page, and a custom CSS stylesheet over a promised set of tokens. | [appearance.md](features/appearance.md) |
| **Agent access** | AI agents and scripts connect over MCP, each agent with its own token, mode and spaces, with an activity feed to watch and undo them, plus `agaric://` deep links. | [agent-access.md](features/agent-access.md) |
| **Views** | Search and replace, Pages, Tags, Advanced Query, Trash, History, Templates, Graph and Settings, plus the page editor, the command palette, the sidebar, tabs and recent pages, Back and Forward, a read-only side pane on desktop, and tap-to-explain help across the app. | [views.md](features/views.md); search syntax: [SEARCH.md](SEARCH.md); the Pages view: [PAGES.md](PAGES.md) |
| **Import & export** | Import from Markdown, Obsidian, Logseq, Notion, Org, Evernote, Joplin and bibliography files, export pages or whole spaces as Markdown, and keep a desktop folder of Markdown in two-way sync with your notes. | [import-export.md](features/import-export.md) |
| **Daily snapshot** | A copy of the database saved every day, the newest few kept, any of them restorable from Settings › Data with the replaced notes kept for 30 days. | [import-export § Daily snapshot (Settings → Data)](features/import-export.md#daily-snapshot-settings--data) |
| **Diagnostics & bug report** | A bug-report dialog that previews the exact report, with diagnostics and integrity-check results, and a native dialog that explains a vault that will not open. | [settings § Diagnostics and bug report](features/settings.md#diagnostics-and-bug-report) |
| **Media & attachments** | Images that fold, resize and open full screen, file attachments, a PDF reader with annotations, and inline audio with voice notes and meetings. | [editor § File attachments](features/editor.md#file-attachments) |
| **Read aloud** | On macOS, Windows and Android the OS voice reads a block, a selection or the whole page aloud, highlighting each block as it goes; hidden on Linux. | [editor § Read aloud](features/editor.md#read-aloud) |

## Cross-cutting facts

Facts that touch every feature, stated once here:

- **All UI is keyboard-reachable.**
  See [keyboard.md](features/keyboard.md).
- **Five languages.**
  English, German, Spanish, French and Brazilian Portuguese, chosen per device in Settings › General (by default the device's language); switching needs no restart and changes date formats too.
  An error the app cannot translate shows in English.
  Translators: [TRANSLATING.md](TRANSLATING.md).
- **Phones get a phone layout.**
  In a window under 768 px wide, or on a touch screen under 500 px tall (a phone on its side), the sidebar becomes a drawer and panels, menus and pickers open as bottom sheets; on touch each view's header scrolls away with its content, and every control has a finger-sized target.
- **A failing disk says so once.**
  When the disk is full, the data folder cannot be written to, or the database is damaged, a banner under the header names the cause and what to do, and stays until dismissed; each failed action still reports itself.
- **All edits are offline-first.**
  They land in the local database first and sync afterwards (see [sync.md](features/sync.md)).
- **Everything is space-scoped by default.**
  The active space filters every list, search, agenda, backlink and history view (see [spaces.md](features/spaces.md)).
- **Animations follow your OS reduced-motion setting** unless Settings › Appearance › *Animations* says otherwise.
