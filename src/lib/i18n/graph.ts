/**
 * i18n namespace: graph
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const graph: Record<string, string> = {
  // Translators: Graph view (page-relationship graph): empty states and error messages;
  // onlyJournal: every page is a journal day, which the graph leaves out by default;
  // tagsLoadFailed is a toast about the tags offered by the tag filter.
  'graph.noPages': 'No pages to visualize',
  'graph.noMatches': 'No pages match the current filters',
  'graph.onlyJournal': 'No pages outside the journal yet',
  'graph.loadFailed': 'Failed to load graph data',
  'graph.tagsLoadFailed': 'Failed to load tags for the filter',

  // Translators: Graph view: screen-reader name of the graph canvas and its screen-reader-only
  // usage hint (Tab, Arrow, Space, Enter, Escape are keyboard keys); "selected" is a live
  // announcement, {{page}} = page title.
  'graph.title': 'Page relationships',
  'graph.keyboardHint':
    'Use Tab to enter the graph, then Arrow keys or typing a name to move between nodes. Space or a click selects a node; Enter or a second click opens its page; Escape clears the selection.',
  'graph.selected': 'Selected "{{page}}"',

  // Translators: Graph view: tooltips and aria-labels of the zoom buttons; also listed as shortcut
  // names in Settings › Keyboard.
  'graph.zoomIn': 'Zoom in',
  'graph.zoomOut': 'Zoom out',
  'graph.zoomReset': 'Fit to view',

  // Translators: Graph view tag filter: label of the tag selector and its option that shows every
  // page.
  'graph.filterByTag': 'Filter by tag',
  'graph.allPages': 'All pages',

  // Local-graph mode — per-page "focus on this page" neighborhood.
  // Translators: Graph view, local-graph control: toggle button that shows only the pages around
  // the open page, its exit, the status text, and a button back to the page focus started from.
  // {{page}} = page title.
  'graph.local.focus': 'Focus on this page',
  'graph.local.exit': 'Exit focus',
  'graph.local.active': 'Showing neighbors of "{{page}}"',
  'graph.local.back': 'Back to "{{page}}"',
  // Translators: Why the toggle is disabled, shown from the (i) button beside it, and toast from
  // the Command palette "Show this page in graph" command; noPageInfo = that (i) button's
  // screen-reader label.
  'graph.local.noPage': 'Open a page to focus the graph on it',
  'graph.local.noPageInfo': 'Why focus is unavailable',
  // Translators: Empty-state message over the graph in local mode; {{page}} = page title.
  'graph.local.seedHidden': '"{{page}}" is hidden by the active filters',
  'graph.local.seedIsTag': '"{{page}}" is a tag, and the graph shows only pages',
  // Translators: Neighborhood depth selector. A "hop" is one link step between pages. depthOption
  // is the aria-label of each number button ({{count}} = 1, 2 or 3); depthGroupLabel names the
  // button group.
  'graph.local.depthLabel': 'Hops',
  'graph.local.depthOption_one': '{{count}} hop',
  'graph.local.depthOption_other': '{{count}} hops',
  'graph.local.depthGroupLabel': 'Neighborhood depth',

  // Translators: Graph view filter bar: its screen-reader name.
  'graph.filter.legend': 'Graph filters',

  // Translators: Graph filter bar: live announcement of the number of filters ({{count}}), and
  // notices at the end of the bar: {{filtered}} of {{total}} pages shown; {{shown}} of {{total}}
  // links drawn when a large graph is cut down. backlinksUnavailableTruncated follows
  // edgesTruncated in the same notice.
  'graph.filter.filtersApplied_one': '{{count}} filter applied',
  'graph.filter.filtersApplied_other': '{{count}} filters applied',
  'graph.filter.showingCount': 'Showing {{filtered}} of {{total}} pages',
  // Count-then-cap — the backend edge cap fired; the graph renders
  // a partial edge set and says so instead of truncating silently.
  'graph.filter.edgesTruncated': 'Showing {{shown}} of {{total}} links — large graph truncated',
  // Sibling of `edgesTruncated`: when the edge cap fires
  // the backend drops the weakest edges first, so per-node backlink counts
  // (and therefore the "Has incoming links" filter dimension) are unreliable
  // too, not just the raw edge count. Rendered alongside `edgesTruncated`.
  'graph.filter.backlinksUnavailableTruncated':
    'Incoming links are not counted while the graph is truncated.',

  // Translators: Graph filter types: rows of the "Add filter" menu, legends of their forms and
  // filter chip labels. On a chip the code adds ": " and the chosen values (e.g. "State: TODO,
  // DONE", "Has due date: Yes"); Yes/No are those values.
  // tagsMore stands for the values when there are three tags or more.
  'graph.filter.tag': 'Tag',
  'graph.filter.tagsMore': '{{name}} and {{more}} more',
  'graph.filter.status': 'State',
  'graph.filter.priority': 'Priority',
  'graph.filter.hasDueDate': 'Has due date',
  'graph.filter.hasScheduledDate': 'Has scheduled date',
  'graph.filter.hasBacklinks': 'Has incoming links',
  'graph.filter.excludeTemplates': 'Exclude templates',
  'graph.filter.excludeJournal': 'Exclude journal pages',
  'graph.filter.yes': 'Yes',
  'graph.filter.no': 'No',
  // Translators: aria-label of a chip's remove button; {{label}} = the chip text, e.g. "State:
  // TODO".
  'graph.filter.removeFilter': 'Remove {{label}} filter',

  // Translators: Graph State filter: checkbox labels for the task states. These are the task
  // keywords written in blocks; keep them identical to the editor's keywords (normally left in
  // English).
  'graph.filter.statusValue.TODO': 'TODO',
  'graph.filter.statusValue.DOING': 'DOING',
  'graph.filter.statusValue.DONE': 'DONE',
  'graph.filter.statusValue.CANCELLED': 'CANCELLED',

  // Translators: Graph Priority filter: checkbox labels; the number in parentheses is the priority
  // level written in blocks, keep it.
  'graph.filter.priorityValue.1': 'High (1)',
  'graph.filter.priorityValue.2': 'Medium (2)',
  'graph.filter.priorityValue.3': 'Low (3)',

  // Translators: Shown in place of a section that crashed: the Graph view filter bar.
  'graph.filterBar.errorBoundary': 'Filter bar failed to render.',
}
