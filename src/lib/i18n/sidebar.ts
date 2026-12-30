/**
 * i18n namespace: sidebar
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const sidebar: Record<string, string> = {
  // Translators: names of the app's main views: Sidebar (left navigation) items, view titles, and
  // inserted as {{view}} in announce.navigatedTo. Short nouns. "Journal" = dated daily notes;
  // "Trash" = deleted items; "History" = log of every edit; "Graph" = map of links between pages.
  'sidebar.pages': 'Pages',
  'sidebar.journal': 'Journal',
  // Translators: button at the top of the Sidebar that creates a new page.
  'sidebar.newPage': 'New page',
  // Translators: screen-reader label of the Sidebar footer icon button that syncs now with the
  // user's other paired devices (an action). It is also the row's label, with the sync state beside
  // it: keep it to about 5 letters, or the state is cut off.
  'sidebar.sync': 'Sync',
  'sidebar.search': 'Search',
  'sidebar.tags': 'Tags',
  'sidebar.trash': 'Trash',
  // Translators: Sidebar: name of the Trash item while its badge shows how many items are in the
  // Trash. {{count}} = number of items in the Trash.
  'sidebar.trashWithCount_one': 'Trash, {{count}} item',
  'sidebar.trashWithCount_other': 'Trash, {{count}} items',
  'sidebar.history': 'History',
  'sidebar.templates': 'Templates',
  'sidebar.graph': 'Graph',
  'sidebar.query': 'Advanced query',

  // Translators: Sidebar header icon button (tooltip and screen-reader label) that shrinks the
  // Sidebar to an icon strip or widens it again; on phones it closes the navigation drawer.
  'sidebar.collapseSidebar': 'Collapse sidebar',
  'sidebar.expandSidebar': 'Expand sidebar',

  // Translators: screen-reader label and tooltip of the controls that show or hide the Sidebar,
  // including its thin draggable edge.
  'sidebar.toggleSidebar': 'Toggle sidebar',
  // Translators: name of the sidebar's edge for screen readers; the arrow keys move it.
  'sidebar.resize': 'Resize sidebar',

  // Translators: screen-reader label of the ☰ button in the phone header that opens the
  // navigation drawer.
  // Accessible name for the mobile header hamburger. Deliberately NOT
  // `sidebar.toggleSidebar` ("Toggle Sidebar"): on a phone there is no
  // visible sidebar to "toggle", the control opens a navigation drawer, and
  // "menu" is the word touch users are scanning the header for.
  'sidebar.openMenu': 'Open navigation menu',

  // Translators: header buttons that return to the previous / next view visited, like a web
  // browser's Back and Forward. "Back" is also a button in a property dialog.
  'nav.back': 'Back',
  'nav.forward': 'Forward',

  // Translators: Sidebar footer sync button: label and tooltip when the device has no network
  // ("Offline", adjective), its default tooltip, and its tooltip while a sync runs.
  'sidebar.offline': 'Offline',
  'sidebar.syncTooltip': 'Sync all devices',
  'sidebar.syncing': 'Syncing...',
  // Translators: The sidebar's Sync row names the sync state beside its "Sync" label; this word
  // is the state after a sync failed ("Failed", past participle). Keep it to a word or two.
  'sidebar.syncStateFailed': 'Failed',
  // Translators: the same row's word while a device is paired and no sync has finished yet
  // ("Never", as in "Never synced"). Keep it to a word or two.
  'sidebar.syncStateNever': 'Never',

  // Translators: Sidebar "Bookmarks" section, listing the pages the user bookmarked: its heading
  // and the hint shown while it is empty.
  // The sidebar Bookmarks section over the one bookmark list.
  'bookmarks.title': 'Bookmarks',
  'bookmarks.emptyHint': 'Bookmark a page to keep it here.',
  // Translators: screen-reader label of a bookmark's remove button; {{title}} = the page title.
  'bookmarks.remove': 'Remove {{title}} from bookmarks',
  // Translators: toast after a page's bookmark was removed, beside an Undo button.
  'bookmarks.removed': 'Removed from bookmarks',
  // Translators: error toast when saving a change to the bookmark list fails.
  'bookmarks.writeFailed': 'Could not save your bookmarks. The list was restored.',
  // Translators: screen-reader instructions read when a bookmark gets keyboard focus; "space",
  // "escape", "enter" and the arrow keys are keyboard keys.
  'bookmarks.reorderInstructions':
    'To reorder a bookmark, press space to pick it up, use the up and down arrow keys to move it, and press space again to drop it. Press escape to cancel. Press enter to open the page.',

  // Translators: navigation label for Properties, the typed fields (such as status or due date)
  // that pages and blocks can carry.
  'sidebar.properties': 'Properties',

  // Translators: screen-reader name of the Sidebar (left navigation), and the hidden description of
  // the navigation drawer on phones.
  'sidebar.label': 'Sidebar',
  'sidebar.mobileDescription': 'Displays the mobile sidebar.',

  // Translators: names of the dark and light color themes.
  'sidebar.themeDark': 'Dark mode',
  'sidebar.themeLight': 'Light mode',

  // Translators: second line of the Sidebar sync button's tooltip, also in the paired-devices list;
  // {{time}} = a relative time such as "5m ago" or "just now".
  'sidebar.lastSynced': 'Last synced {{time}}',
  'sidebar.lastSyncedNever': 'Never synced',

  // Translators: relative times inserted as {{time}} / {{ago}} in "Last synced …", "Last checked …"
  // and similar lines, so "just now" is lowercase. Keep them very short; m / h / d = minutes /
  // hours / days. One form serves every {{count}}.
  'sidebar.justNow': 'just now',
  'sidebar.minutesAgo': '{{count}}m ago',
  'sidebar.hoursAgo': '{{count}}h ago',
  'sidebar.daysAgo': '{{count}}d ago',

  // Translators: name of the Settings view: Sidebar footer button and view title.
  'sidebar.settings': 'Settings',

  // Translators: the control that opens Quick capture (jot a note straight into the journal):
  // screen-reader label of the round red pen button in a phone's bottom bar, visible label of the
  // row under New page in a tablet's sidebar.
  'quickCapture.openButton': 'Quick capture',

  // Translators: screen-reader name of a phone's bottom bar: Journal, Agenda, Capture, Pages, Search.
  'phoneNav.label': 'Main navigation',

  // Translators: Android: the entry that opens Quick capture in the list a long press on
  // Agaric's icon shows, above Today and Search. Keep it under about 20 characters.
  'launcherShortcut.newNote': 'New note',
}
