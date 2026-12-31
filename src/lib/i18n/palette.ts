/**
 * i18n namespace: palette
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const palette: Record<string, string> = {
  // Cmd+K palette dialog.
  // Translators: Command palette (Ctrl+K): dialog name, screen-reader-only title and description,
  // search input placeholder and aria-label, results list name.
  'palette.dialogLabel': 'Quick search',
  'palette.dialogTitle': 'Search palette',
  'palette.dialogDescription': 'Search for pages and blocks, then run a command.',
  'palette.placeholder': 'Type to search a page or a block…',
  'palette.inputLabel': 'Search pages and blocks',
  'palette.resultsLabel': 'Palette results',

  // Translators: Command palette: group heading for recently opened pages.
  'palette.recentTitle': 'Recent',

  // Translators: Command palette: info strip after typing [[ (picking a page inserts a link; Enter
  // is the key); no page matches ({{query}} = typed text); an error after Enter, when the block
  // being edited is gone ({{title}} = page title); the last row, which opens the Search view (its
  // shortcut follows it).
  'palette.linkModeBadge': 'Linking to page — Enter inserts',
  'palette.noPageMatch': 'No page named “{{query}}”. Type more to refine.',
  'palette.linkNotInserted':
    'The link to “{{title}}” was not inserted: the block it was for is gone.',
  'palette.escalateLabel': 'Search all pages, with filters',

  // Translators: Command palette search results: a page group's screen-reader label
  // ({{pageTitle}}), and a row under it; {{count}} = further matches in that page (keep the +).
  'palette.groupMatchesLabel': 'Matches in {{pageTitle}}',
  'palette.moreInThisPage_one': '+{{count}} more in this page',
  'palette.moreInThisPage_other': '+{{count}} more in this page',

  // Translators: Command palette and Search view: shown when nothing matches ({{query}} = typed text).
  'palette.noResults': 'No matches for “{{query}}”.',

  // Footer hint split into per-chord strings so each
  // chord renders as a `<kbd>` chip in the visible UI. Concatenating
  // the chord + label inside one string would put the kbd icon in
  // user-facing translation, which is fragile.
  // Translators: Command palette footer: each hint follows a key chip (↵, Ctrl+Enter, Tab,
  // esc). Very short lowercase words. "actions" is the menu of what can be done with the row. footerHintOpenNewTab replaces footerHintOpen when the palette was opened
  // to fill a new tab.
  'palette.footerHintOpen': 'open',
  'palette.footerHintOpenNewTab': 'open in a new tab',
  'palette.footerHintNewTab': 'new tab',
  'palette.footerHintActions': 'actions',
  'palette.footerHintClose': 'close',

  // Translators: Command palette: screen-reader loading text, and the input placeholder in commands
  // mode.
  'palette.searching': 'Searching…',
  'palette.commandsPlaceholder': 'Run a command…',
  // Translators: Command palette input placeholder in tags mode, and in help mode, which lists the
  // keyboard shortcuts.
  'palette.tagsPlaceholder': 'Type to find a tag…',
  'palette.helpPlaceholder': 'Type to find a shortcut…',

  // Translators: Command palette mode chip: short name of the current mode, and its aria-label
  // ({{mode}} = one of the mode names).
  'palette.modeSearch': 'Search',
  'palette.modeCommands': 'Commands',
  'palette.modeChipLabel': 'Switch palette mode (current: {{mode}})',

  // Translators: Command palette, commands mode: group headings.
  'palette.cmdGroupNavigate': 'Navigate',
  'palette.cmdGroupAction': 'Actions',

  // One entry per `NAV_ITEMS` destination (`nav-items.ts`), plus the Agenda and
  // the Settings › App health tab.
  // Translators: Command palette: navigation commands. "App health" is a Settings tab; "Query view"
  // is the advanced query builder; "…" means a further step follows.
  'palette.cmdGoJournal': 'Open Journal view',
  // Translators: "Agenda", "Week", "Month" and "Stream" are the ways the Journal shows its days.
  'palette.cmdGoAgenda': 'Open Agenda',
  'palette.cmdGoWeek': 'Open Week',
  'palette.cmdGoMonth': 'Open Month',
  'palette.cmdGoStream': 'Open Stream',
  'palette.cmdGoPages': 'Open Pages view',
  'palette.cmdGoTags': 'Open Tags view',
  'palette.cmdGoGraph': 'Open Graph view',
  'palette.cmdShowPageInGraph': 'Show this page in graph',
  'palette.cmdGoTemplates': 'Open Templates view',
  'palette.cmdGoQuery': 'Open Query view',
  'palette.cmdGoStatus': 'Open App health',
  'palette.cmdGoTrash': 'Open Trash',
  'palette.cmdGoHistory': 'Open History',
  'palette.cmdGoSettings': 'Open Settings',
  'palette.cmdSearchEverywhere': 'Search across all pages…',
  // Translators: Command palette: opens one section of Settings; {{name}} = the section's name.
  'palette.cmdSettingsSection': 'Settings › {{name}}',
  // Translators: Command palette: acts on the open page; {{name}} = the space it moves to.
  'palette.cmdRenamePage': 'Rename page',
  'palette.cmdMovePage': 'Move to space “{{name}}”',
  // Translators: Command palette: opens the space called {{name}}.
  'palette.cmdSwitchSpace': 'Switch to space “{{name}}”',
  // Translators: Command palette: opens the import buttons in Settings › Data.
  'palette.cmdImport': 'Import…',
  // Translators: everyday words that find a command, separated by spaces and never shown. Give the
  // words people type in your language, not a translation: for the theme command, the Trash, moving
  // a page to the Trash, the edit history, the Journal's month, copying a page as Markdown and the keyboard shortcuts.
  'palette.keywords.theme': 'dark light mode color colors colour colours',
  'palette.keywords.focusMode': 'zen distraction free fullscreen writing',
  'palette.keywords.trash': 'bin deleted restore',
  'palette.keywords.deletePage': 'delete page remove bin',
  'palette.keywords.history': 'versions changes',
  'palette.keywords.month': 'calendar',
  'palette.keywords.copyMarkdown': 'export',
  'palette.keywords.shortcuts': 'help keys',

  // Global actions that already existed as keyboard shortcuts but
  // had no palette entry.
  // Translators: Command palette: action commands. "Toggle theme" goes to the last light or dark
  // theme; "page mode" = one editor for the whole page instead of block by block; "New meeting"
  // opens the dialog that creates a meeting page; "Copy page as Markdown" copies it to the
  // clipboard.
  'palette.cmdCreateNewPage': 'Create new page',
  'palette.cmdQuit': 'Quit Agaric',
  'palette.cmdNewMeeting': 'New meeting',
  'palette.cmdGoToToday': 'Go to today',
  'palette.cmdToggleSidebar': 'Toggle sidebar',
  'palette.cmdToggleFocusMode': 'Focus mode',
  'palette.cmdToggleTheme': 'Toggle theme',
  'palette.cmdTogglePageMode': 'Switch this page between blocks and page mode',
  'palette.cmdReopenClosedTab': 'Reopen closed tab',
  'palette.cmdNavigateBack': 'Go back',
  'palette.cmdNavigateForward': 'Go forward',
  'palette.cmdExportPageMarkdown': 'Copy page as Markdown',
  'palette.cmdReadPageAloud': 'Read page aloud',
  'palette.cmdStopReading': 'Stop reading aloud',
  // Translators: Error toast when "Copy page as Markdown" runs with no page open.
  'palette.noActivePage': 'No page is open to copy',
  // Translators: Error toast when "Bookmark this page" runs with no page open.
  'palette.noPageToBookmark': 'No page is open to bookmark',
  // Translators: Command that opens the keyboard shortcuts list.
  'palette.cmdKeyboardShortcuts': 'Keyboard shortcuts',
  // Translators: Empty state of commands mode.
  'palette.commandsEmpty': 'No commands match — clear the input to see all.',

  // Recent commands strip rendered above Navigate/Actions
  // when the commands-mode filter is empty.
  // Translators: Command palette, commands mode: heading of recently run commands.
  'palette.recentCommandsTitle': 'Recent',

  // `#` (tags) and `?` (help) prefix modes.
  // Translators: Command palette mode chip names (short): tags mode and help (keyboard shortcuts)
  // mode.
  'palette.modeTags': 'Tags',
  'palette.modeHelp': 'Help',

  // Compact hint showing the prefix vocabulary on the search-mode chip
  // row. With four prefixes the long form ("Type > for commands")
  // doesn't fit; we abbreviate to the glyphs.
  // Translators: Command palette header hint. >, #, ? and [[ are typed prefix characters: keep
  // them; the words must stay very short ("link" = link to a page, named last and only where
  // text is being edited).
  'palette.modeHint': '> commands · # tags · ? help',
  'palette.modeHintLink': '[[ link',

  // Hint shown when the user is INSIDE a non-search mode — the chip
  // is the way back.
  // Translators: Command palette header hint outside search mode; "chip" is the mode chip beside
  // it.
  'palette.modeBackHint': 'Back to search',

  // Tags mode placeholder + status messages.
  // Translators: Command palette, tags mode: group heading, empty states (Enter is the key), and a
  // stand-in for a tag with no name.
  'palette.tagsTitle': 'Tags',
  'palette.tagsWelcomeEmpty': 'Type to filter tags. Enter opens the tag in Search.',
  'palette.tagsNoResults': 'No tags match.',
  'palette.tagsUnnamed': '(unnamed)',

  // Help mode placeholder.
  // Translators: Command palette, help mode (lists keyboard shortcuts): empty state.
  'palette.helpEmpty': 'No shortcuts match the filter.',

  // Bookmark affordance on the recents rows. Removing is worded
  // identically in the sidebar, so both surfaces read `bookmarks.remove`.
  // Translators: Command palette: tooltip and aria-label of the bookmark button on a recent-page
  // row; {{title}} = page title.
  'palette.bookmarkPage': 'Bookmark {{title}}',

  // Per-row action menu labels.
  // Translators: Command palette: action menu of a result row (opened with Tab or the … button).
  // "Open" is the verb; "Open page" is for a block row (opens the page holding it).
  'palette.actionOpen': 'Open',
  'palette.actionOpenPage': 'Open page',
  'palette.actionOpenNewTab': 'Open in new tab',
  'palette.actionBookmark': 'Bookmark',
  'palette.actionRemoveBookmark': 'Remove bookmark',

  // Expanded action sets.
  // Translators: Command palette action menu: more items; "Reveal" shows the page in the Pages view
  // list.
  'palette.actionReveal': 'Reveal in Pages view',
  'palette.actionCopyPageLink': 'Copy page link',
  'palette.actionCopyBlockLink': 'Copy block link',
  'palette.actionRemoveFromRecents': 'Remove from recents',

  // Translators: Toasts after copying a link from the Command palette; copyFailed also follows the
  // editor's copy-block-link shortcut.
  'palette.copyPageLinkSuccess': 'Page link copied to clipboard',
  'palette.copyLinkSuccess': 'Block link copied to clipboard',
  'palette.copyFailed': 'Could not access clipboard',
}
