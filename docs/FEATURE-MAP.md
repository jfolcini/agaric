<!-- markdownlint-disable MD060 -->
# Agaric Features

What a user can do with Agaric.
Each linked file is self-contained — open just the one you need.

This page is an index: one line per area, with the detail in the linked `docs/features/` file.

Companion docs: [`docs/UI-MAP.md`](UI-MAP.md) (surface vocabulary + glossary) · [`docs/UX.md`](UX.md) (conventions for building UI) · `AGENTS.md` (architectural invariants) · [`docs/session-log/`](session-log/README.md) (chronological history; one file per session).

## Feature catalog

| Area | What you can do | Detail |
| --- | --- | --- |
| **Journal & agenda** | Journal views over your dated blocks, from a single day to a continuous stream, with per-day task panels and an Agenda that also lists the future occurrences of repeating tasks. | [journal-and-agenda.md](features/journal-and-agenda.md) |
| **Editor** | Block outliner with Markdown formatting, folding and multi-select, plus Edit as Markdown (a whole page as one plain-text buffer) and Page mode (a page as one document). | [editor.md](features/editor.md) |
| **Canvas** | A page shown as a board of cards that pans and zooms, each card one of its blocks, moved, resized, styled and joined by connectors (by drag or from the keyboard), opened at a card from search or a link, with the page's outline a switch away. | [editor § Canvas](features/editor.md#canvas) |
| **Pickers & slash menu** | Inline pickers, each opened by typing a trigger character, for links, tags, block references, queries, properties and emoji, plus a slash menu for inserting structure and metadata. | [pickers-and-slash.md](features/pickers-and-slash.md) |
| **Keyboard** | Every action is reachable from the keyboard, with customisable shortcuts whose global ones follow Obsidian's. | [keyboard.md](features/keyboard.md) |
| **Properties** | Typed, per-space properties on any block, including built-in task and repeat keys, with definitions managed and bulk-edited in Settings. | [properties.md](features/properties.md) |
| **Tags & links** | Nested first-class tags with notes pages and boolean filters, rename-safe page and block links, a References section on each page, and live inline query blocks. | [tags-and-links.md](features/tags-and-links.md) |
| **Embeds** | A block's or page's subtree shown live on another page, read-only until you unlock one to edit its text in place. | [tags-and-links § Embeds](features/tags-and-links.md#embeds) |
| **Issue & PR status** | A link to a GitHub issue or pull request, or a GitLab issue or merge request, shows its current state beside it once its host is added in Settings › GitHub & GitLab. | [editor § Issue and pull-request status](features/editor.md#issue-and-pull-request-status) |
| **Spaces** | Separate contexts such as Personal and Work, each with its own journal, tabs and hotkey, between which pages move safely. | [spaces.md](features/spaces.md) |
| **Sync** | Sync your own devices peer-to-peer over local WiFi after pairing by QR code or passphrase, with CRDT merges, quiet background sync and an optional internet fallback. | [sync.md](features/sync.md) |
| **Appearance** | Headings that scale with the text size, right-to-left text, printing a page, and a custom CSS stylesheet over a promised set of tokens. | [appearance.md](features/appearance.md) |
| **Agent access** | AI agents connect over MCP, each with its own token, mode and spaces, alongside an activity feed, `agaric://` deep links and quick-capture links. | [agent-access.md](features/agent-access.md) |
| **Views** | Search and replace, Pages, Tags, Advanced Query, Trash, History, Templates, Graph and Settings, plus the sidebar, tabs, a read-only side pane for a second page on desktop, layout columns and tap-to-explain help across the app. | [views.md](features/views.md) |
| **Back / Forward** | Browser-style Back and Forward through the days, pages and views visited in the current space, from the header, keys, mouse buttons or Android's back gesture. | [views § Back and Forward](features/views.md#back-and-forward) |
| **Import & export** | Import from Markdown, Obsidian, Logseq, Notion, Org, Evernote, Joplin and bibliography files, export pages or whole spaces as Markdown, and mirror a vault to a folder on desktop. | [import-export.md](features/import-export.md) |
| **Daily snapshot** | A copy of the database saved every day, the newest few kept, any of them restorable from Settings › Data with the replaced notes kept for 30 days. | [import-export § Daily snapshot (Settings → Data)](features/import-export.md#daily-snapshot-settings--data) |
| **Diagnostics & bug report** | A bug-report dialog that previews the exact report, with diagnostics and integrity-check results, and a native dialog that explains a vault that will not open. | [views § Diagnostics and bug report](features/views.md#diagnostics-and-bug-report) |
| **Media & attachments** | Images that fold, resize and open full screen, file attachments, a PDF reader with annotations, inline audio with voice notes and meetings, and full-screen diagrams and math. | [editor § File attachments](features/editor.md#file-attachments) |
| **Read aloud** | On macOS, Windows and Android the OS voice reads a block, a selection or the whole page aloud, highlighting each block as it goes; hidden on Linux. | [editor § Read aloud](features/editor.md#read-aloud) |
| **Emoji picker** | A picker for browsing the full emoji set, opened from the slash menu or the toolbar, that inserts the chosen emoji at the caret. | [pickers-and-slash § Emoji picker](features/pickers-and-slash.md#emoji-picker) |
| **Draft autosave** | What you are typing is saved locally and restored on the next start if the app crashed mid-edit. | [editor § Drafts (autosave)](features/editor.md#drafts-autosave) |
| **Debounced content commit** | Typing is saved after a short pause, so edits from two devices to the same block merge instead of one overwriting the other. | [editor § Typing commits while you type](features/editor.md#typing-commits-while-you-type) |
| **Optimistic block writes** | Creating, removing, moving and indenting blocks shows at once and is rolled back if the save fails. | [editor § Instant block edits](features/editor.md#instant-block-edits) |
| **Leaked empty-block cleanup** | A blank block holding nothing is removed when you leave it, and blank blocks already stored go to the Trash at startup, without touching undo. | [editor § Empty blocks tidy away](features/editor.md#empty-blocks-tidy-away) |
| **Page-open prefetch** | Pointing at or focusing a page link loads that page in advance, so it opens without waiting. | [editor § Page-open prefetch](features/editor.md#page-open-prefetch) |

## Cross-cutting facts

A handful of facts touch every feature; rather than repeat them in each file:

- **All UI is keyboard-reachable.**
  See [features/keyboard.md](features/keyboard.md).
- **All text is internationalised** via i18next.
  Every visible string — toasts, ARIA labels, empty states, error messages — passes through `t()`.
  The backend writes its refusals in English, so a coded one (`ValidationCode`) or a sanitized internal error shows a translated sentence instead, and debug mode adds the backend's words and code (`src/lib/error-display.ts`); an uncoded refusal, or a taken page title, shows the backend's words.
  Every shipped locale is complete: English, statically bundled because it is the fallback, plus German, Spanish, French and Portuguese (Brazilian), each a lazily-imported chunk.
  `locale-catalogs.test.ts` fails on any English key a shipped locale lacks, so new copy lands translated, and `translator-context.test.ts` on an English key without a `// Translators:` note saying where it appears.
  The guide for translators and reviewers, with the shared glossary, is `docs/TRANSLATING.md`.
  A regional variant (`pt-PT`, `es-419`) is a catalog of only the keys it overrides, layered over its base language.
  In debug mode the language select also offers a pseudo-locale (`en-XA`), generated from English when it loads: accented, about 40% longer and wrapped in `⟦…⟧`, so hardcoded strings, truncation and overflow show on screen (`docs/TRANSLATING.md`).
  The language is a device-scoped preference (Settings → General) that defaults to following the device, switches without a restart, and drives `<html lang>` and every date format.
  `src/lib/i18n/locales.ts`, `src/hooks/useLanguage.ts`.
- **Two sizes, per device.**
  Settings → Appearance → Note text size scales the text of notes only.
  On desktop, Zoom (also `Ctrl+=`, `Ctrl+-`, `Ctrl+0`, rebindable) scales the whole interface through the webview's page zoom, which reflows rather than magnifies; its largest step keeps the default window at least as wide as the narrowest phone layout, so no view scrolls sideways (#5646).
  Whether Android follows the system font size is not yet checked on a device.
  `src/hooks/useFontSize.ts`, `src/hooks/useInterfaceZoom.ts`.
- **All interactive elements meet a 44 px touch floor** on coarse-pointer devices (see `docs/UX.md` § Touch & responsive); a text button, select trigger or segmented toggle paints one 36 px height whatever its size, a chip its desktop size, and each takes the rest of its 44 px as an invisible hit area (#7040), except the tag, page-link and block-reference chips inside block text; a tag chip in a list row (the Tags browser, agenda and task lists, projected repeat occurrences) reaches 44 px in height (#6532).
- **On a touch phone a view's header scrolls away with its content** (a narrow mouse window keeps it pinned, #5992), except the search field of Pages and Search, which stays pinned; each screen shows one title, and Pages' header is one row: search, a sort icon, a ⋮ menu with the saved views and Tags and Query, and New page as an icon (#5955).
- **On a phone panels, dialogs, menus and popovers with a field open as bottom sheets** (block properties, History, Outline, Keyboard shortcuts, New page, the voice note and meeting dialogs, the date picker, the block, page, Pages ⋮, toolbar *More*, toolbar *Date* and space menus, the toolbar's *Turn into*, and the tag, tag colour, property, filter, link and code language pickers) square from edge to edge, with no grab bar, and toasts sit at the bottom beside the capture button, the full width while it is hidden, above the keyboard when it is up (#5957, #7040, #7155).
  Rows and menu items fill while pressed, and an icon button's glyph is 20 px in its 44 px touch box.
- **On a phone text starts on one 16 px edge**: headings, block text, a sheet's contents and a settings card's contents (#5958); a sheet and a settings card keep it up to 768 px, where the headings' smaller sizes also stop (#7040).
- **A phone on its side is still a phone** (#7040): a window under 768 px wide, or a touch screen under 500 px tall, gets the drawer, the bottom sheets and the menu sheets, and on touch the phone header, with no tab bar and each view's header scrolling away.
  How much a row holds (Pages' one-row header, the property chip cap) follows the width alone.
- **A failing disk says so once.**
  When the disk is full, the data folder cannot be written to, or the database is damaged, a banner under the header names the cause and what to do, and stays until dismissed; each failed action still reports itself (#6554).
- **All edits are offline-first.**
  They land in the local SQLite database first and sync afterwards (see [features/sync.md](features/sync.md)).
- **Everything is space-scoped by default.**
  The active space filters every list, search, agenda, backlink and history view (see [features/spaces.md](features/spaces.md)).
- **Reduced motion is respected** globally; JS-driven animations check explicitly (see `docs/UX.md` § Accessibility).

## Roadmap

Features that aren't yet shipped or that are intentionally deferred are tracked separately.
The major outstanding items today:

- **OS notifications** — *desktop reminders ship; nothing more is planned*.
  A maintenance job (`src-tauri/src/reminders.rs`, on the 60 s daemon tick) fires one OS notification per open task on its `due_date`, at the reminder time set in Settings → Tasks & reminders, while the app is running (minimised counts; closed does not).
  A per-`(block, date)` ledger in `app_settings` keeps a tick or a restart from notifying twice; preferences are device-local (`get_reminder_settings` / `set_reminder_settings`, off by default).
  Dispatch is the fire-now `notify_task` path (`src-tauri/src/commands/notifier.rs`; Linux via notify-rust, macOS/Windows via `tauri-plugin-notification`).
  Not built, and dropped when #4554 was narrowed to the desktop slice, so no issue tracks them: `scheduled_date` as an anchor, the Android arm (OS alarms), lead offsets and a per-task `reminder` property, the catch-up digest, tap-to-open, snooze.
- **Working two-device sync** — the *transport* is done: the iroh QUIC port shipped (#78, plan #3464), replacing the WebSocket + TLS + cert-hash-TOFU stack, with mDNS (`iroh-mdns-address-lookup`, added to the bound endpoint) advertising `_agaricv1._udp` with each peer's `endpoint_id` as the instance name.
  The defect that stopped a first-ever pairing being initiated at all (#3502 — daemon policy rather than transport, so the port carried it across unchanged) is fixed.
  A first-ever pair has now been observed against two live devices (Linux desktop and Android phone, both 0.9.8) over QUIC on a real LAN, retiring the Android half of the old unverified claim.
  What that run surfaced is that the remaining failure modes are largely environmental — a VPN tunnel capturing a publicly-numbered LAN, and a default-deny host firewall.
  The pair also exposed three real defects: an initiator-side apply that aborted on `blocks.parent_id` (#4083, the one that broke sync outright); a responder-only device recording no progress, so it reads as never-synced and is marked due every tick (#4084); and every initiator `SyncEvent` carrying an empty `remote_device_id` (#4085).
  All three are fixed on main.
  The run is recorded in [`session-1345`](session-log/sessions-1301-1400.md).
  Two-way sync is verified by `e2e-tauri/sync-two-device.e2e.ts` on every PR that touches code the real-backend lane covers and in daily Android ↔ Linux use; **QUIC/UDP behaviour on restrictive WiFi is still unverified**.
  Known follow-ups from the cutover: #3511 (asymmetric per-peer lock during the pairing window), #3512 (wire compression retired), #3513 (inbound single-homed), #3514 (silent one-time re-TOFU for migrated installs), #3515 (10 s dead-peer dial).
