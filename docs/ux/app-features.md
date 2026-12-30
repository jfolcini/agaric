# App-specific features

- **Spaces.**
  Each space has its own slice of nav state (`currentView`, recent pages, tabs, journal mode).
  Switching spaces flips them.
  `Alt+1`-`Alt+9` switch by index.
  The sidebar header collapses **SpaceSwitcher** to **SpaceAccentBadge** in icon-rail mode.
  Cross-space links to a foreign-space target render via the existing broken-link variant; the actual block is never resolved across spaces.
- **Journal.**
  Dated modes use the date cursor to scope their content; the continuous Stream and task-focused Agenda do not, so they hide the previous/next stepper and date display.
  **DuePanel** / **DonePanel** are children of journal modes, not standalone views — clicking a Due / Done badge scrolls them into view, doesn't navigate.
  See [Journal & Agenda](../features/journal-and-agenda.md) for the mode catalog.
- **Block zoom-in.**
  Title is a text link in a breadcrumb (`Page › Section › Block`), not a pill — the breadcrumb implies "you're inside this".
- **Inline query blocks.**
  `{{query …}}` blocks render a filtered list inline.
  Edit-on-click; the body is the query, not the results.
- **Agenda projection.**
  Agenda mode lists the projected occurrences of repeating tasks below the committed ones, leaving out an occurrence on its task's own date.
- **Templates.**
  Template-tagged pages (`template = true` property).
  The template picker (slash command + button) inserts the template's child blocks under the current block; dynamic variables substitute on insertion.
- **Property drawer.**
  Sheet slide-in, as wide as Block history (512 px on desktop), with one `PropertyRowEditor` per property + the built-in date fields at the top.
  A property's name is a plain muted label, never a bordered chip, and a date field at rest reads as the date chips do ("Nov 25"), showing the ISO date to edit on focus.
  Blur-to-save semantics (`unsavedField`: Enter leaves the field, Escape first puts the stored value back, then closes the surface); add via `AddPropertyPopover`, after which the added row has the caret.
- **Kebab menu.**
  `PageHeaderMenu` is the canonical placement for page-level actions, in separated groups: Add (alias, tag, properties, icon), View (outline, headings, history, graph, new tab), Template, Edit (undo, redo, editing mode, Edit as Markdown, move to space), then *Export* (copy link, Markdown, save file, print), and Delete alone at the bottom.
  *Move to space* and *Export* hold rows of their own, which open in place on a desktop and drill in on a phone's sheet.
  Don't sprinkle these actions elsewhere.
- **GraphView.** d3-force in a Web Worker (fallback to main thread).
  Keyboard nav + reduced-motion checks both honoured.
- **MCP.**
  Read-only + read-write tool modules under `src-tauri/src/mcp/{tools_ro,tools_rw}/`.
  Agent activity UI in `src/components/agent-access/` (`ActivityFeed`, `McpStatusSection`, `SessionRevertControls`).
