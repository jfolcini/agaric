/**
 * i18n namespace: tabs
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const tabs: Record<string, string> = {
  // Translators: screen-reader name of the strip of recently visited pages under the header.
  'recent.ariaLabel': 'Recently visited pages',

  // Translators: shown in the Sidebar Bookmarks section for a page that has no title.
  'recent.untitled': 'Untitled',

  // Translators: closing an editor tab (pages open as tabs in the TabBar above the view);
  // {{label}} = the tab's page title.
  'tabs.close': 'Close tab',
  // Translators: rows of a tab's right-click menu, after tabs.close.
  'tabs.closeOthers': 'Close other tabs',
  'tabs.closeToTheRight': 'Close tabs to the right',
  // Translators: the + after the last tab.
  'tabs.new': 'New tab',
  'tabs.closeTab': 'Close tab: {{label}}',

  // Translators: opening a page in a new editor tab: a menu item (block menu, right-click on a page
  // link), and an Announcer message (spoken by the screen reader) when it opens; {{title}} = the
  // page title.
  'tabs.openInNewTab': 'Open in new tab',
  'tabs.openedInBackground': 'Opened {{title}} in a new tab',

  // Translators: the side pane, a second page shown read-only to the right of the view (desktop).
  // label: the pane's screen-reader name; {{title}} = the page title. opened: an Announcer message
  // (spoken by the screen reader) when a Shift+clicked link opens there. close / resize: its close
  // button and the divider that is dragged, or moved with the arrow keys, to change its width.
  // emptyPage: shown in the pane for a page with no blocks.
  'sidePane.label': 'Side pane: {{title}}',
  'sidePane.openIn': 'Open in side pane',
  'sidePane.opened': 'Opened {{title}} in the side pane',
  'sidePane.close': 'Close side pane',
  'sidePane.resize': 'Resize side pane',
  'sidePane.emptyPage': 'This page has no blocks.',

  // Translators: Focus mode hides everything around a page's notes. Always the full name, as
  // "focus" alone reads as the keyboard focus. exit: the button that leaves it, always at the top
  // right. enteredKeys / enteredTouch: the message on entering it, with the keys that leave it
  // ({{escape}} = Esc, {{toggle}} = F11, or what the user set) or, without a keyboard, the button.
  // left: an Announcer message (spoken by the screen reader). wrongView: shown where it cannot be
  // turned on; Day, Week and Stream are the journal's tabs (`journal.dayTab`, …).
  'focusMode.exit': 'Exit Focus mode',
  'focusMode.enteredKeys': 'Focus mode. Press {{escape}} or {{toggle}} to leave.',
  'focusMode.enteredTouch': 'Focus mode. Leave with the button at the top right.',
  'focusMode.left': 'Focus mode off',
  'focusMode.tooNarrow': 'The window is too narrow for Focus mode',
  'focusMode.wrongView': 'Focus mode works on a page and in the journal’s Day, Week and Stream',

  // Translators: TabBar (strip of open editor tabs above the view) and its tab-switcher pop-up:
  // fallback tab name, screen-reader names, the switcher's filter placeholder and no-match message,
  // and a hidden screen-reader marker on the current tab.
  'tabs.untitled': 'Untitled',
  'tabs.tabList': 'Editor tabs',
  'tabs.switcher': 'Switch tab',
  'tabs.switcherFilter': 'Filter open tabs',
  'tabs.switcherNoMatch': 'No open tab matches',
  'tabs.activeTab': 'Active tab',

  // Translators: names of tab actions: close the current tab, go to the next / previous tab.
  'tabs.closeActiveTab': 'Close active tab',
  'tabs.nextTab': 'Next tab',
  'tabs.previousTab': 'Previous tab',

  // Translators: screen-reader instructions read when a tab gets keyboard focus; "space", "escape"
  // and the arrow keys are keyboard keys.
  'tabs.reorderInstructions':
    'To move a tab, press space to pick it up, use the left and right arrow keys to move it, and press space again to drop it. Press escape to cancel.',
}
