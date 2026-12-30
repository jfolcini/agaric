/**
 * i18n namespace: common
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const common: Record<string, string> = {
  // Translators: generic action labels reused across the app (buttons in dialogs, toolbars, toasts
  // and error screens); keep them short. "Add block" appends an empty block to a page.
  'action.addBlock': 'Add block',
  'action.save': 'Save',
  'action.cancel': 'Cancel',
  'action.delete': 'Delete',
  // Translators: button that saves the file being looked at to the device (verb).
  'action.download': 'Download',
  'action.moveToTrash': 'Move to Trash',
  'action.undo': 'Undo',
  'action.redo': 'Redo',
  'action.retry': 'Retry',
  'action.dismiss': 'Dismiss',
  // Translators: button on a startup warning toast that opens the settings page to review it.
  'action.review': 'Review',
  'action.reload': 'Reload',
  // Translators: button under a list that loads more items; "Loading…" replaces it meanwhile.
  'action.loadMore': 'Load more',
  'action.loading': 'Loading\u2026',
  // Translators: screen-reader label of the × button that empties a search field (verb).
  'action.clear': 'Clear',

  // Translators: title of the keyboard-shortcut reference panel (opened with "?"), and the heading
  // of its section on Markdown text syntax.
  'shortcuts.title': 'Quick reference',
  'shortcuts.syntaxSection': 'Syntax',

  // Translators: screen-reader label of a collapsible panel header in the Journal;
  // {{section}} = the panel title, such as "Due" or "Done".
  'common.expand': 'Expand {{section}}',
  'common.collapse': 'Collapse {{section}}',

  // Translators: "(empty)" stands in for the text of a block that has none (search results, task
  // lists); "Untitled" stands in for the title of a page that has none.
  'common.empty': '(empty)',
  'common.untitled': 'Untitled',

  // Translators: sort direction, inserted as {{direction}} in backlink.sortDirectionLabel ("Sorted
  // {{direction}}, click to reverse"), so lowercase.
  // Direction tokens interpolated into translated sort aria-labels.
  'common.ascending': 'ascending',
  'common.descending': 'descending',

  // Translators: screen-reader label of a loading placeholder (grey shapes shown while content
  // loads).
  // Default label for the shared LoadingSkeleton busy region.
  'common.loading': 'Loading',

  // Translators: skip link, visible only when a keyboard user tabs to it at the top of the window.
  'accessibility.skipToMain': 'Skip to main content',

  // Translators: screen-reader label of the "…" button in a breadcrumb (the page's path) that shows
  // the hidden middle parts.
  'breadcrumb.showHidden': 'Show hidden breadcrumbs',

  // Translators: "Close" = screen-reader label of the × button of dialogs and panels, also a
  // visible button in the Edit as Markdown view; "Loading…" = screen-reader label of spinners.
  'ui.close': 'Close',
  'ui.loading': 'Loading…',

  // Translators: default buttons of ConfirmDialog; "Confirm" is also its default title. The
  // sentence between them is the body of a confirmation with nothing else to add.
  'dialog.cancel': 'Cancel',
  'dialog.cannotUndo': "You can't undo this.",
  'dialog.confirm': 'Confirm',

  // Translators: drag-and-drop messages spoken by the screen reader while reordering blocks,
  // bookmarks, tabs or board cards; {{block}} = the dragged item's text, {{target}} = the item
  // under it. "block" replaces that text when a block is empty (inserted mid-sentence: lowercase).
  // Dnd-kit screen-reader announcements for block drag-and-drop.
  // `DndContext`'s `accessibility` prop wires these in place of dnd-kit's
  // default announcements, which read the raw block ULID. `{{block}}` /
  // `{{target}}` resolve to the dragged/over block's trimmed content, or
  // `dnd.genericBlock` when that content is empty.
  'dnd.genericBlock': 'block',
  'dnd.pickedUp': 'Picked up {{block}}.',
  'dnd.movedOver': '{{block}} moved over {{target}}.',
  'dnd.movedOutside': '{{block}} is no longer over a drop target.',
  'dnd.dropped': '{{block}} dropped over {{target}}.',
  'dnd.droppedOutside': '{{block}} dropped.',
  'dnd.cancelled': 'Dragging {{block}} cancelled.',
  // Translators: read when a block's drag handle gets keyboard focus; "space", "enter", "escape"
  // and the arrow keys are keyboard keys.
  'dnd.screenReaderInstructions':
    'To pick up a block, press space or enter. While dragging, use the arrow keys to move the block up, down, or change its indent level. Press space or enter again to drop the block in its new position, or press escape to cancel.',

  // Translators: the "Add filter" menu of Pages, Query, Graph, Agenda, Search and the references:
  // its button, the button in a filter's form that adds it, the label of the back arrow above that
  // form, the property drop-down before one is picked and when there are none, and the page path
  // field's placeholder: translate the sample name, keep the "/*". "This page" is a choice of page:
  // the one the query stands on.
  'filters.addFilter': 'Add filter',
  'filters.thisPage': 'This page',
  'filters.add': 'Add',
  'filters.back': 'Back to all filters',
  'filters.pickProperty': 'Pick a property',
  'filters.noProperties': 'No properties yet',
  'filters.pathPlaceholder': 'e.g. Work/*',

  // Translators: what each kind of filter could look like, small and grey at the end of its row in
  // the "Add filter" menu. Lowercase, very short. Keep "#", "/", "/*" and "=" as they are.
  'filters.example.tag': '#work',
  'filters.example.tagPrefix': 'work/',
  'filters.example.path': 'Work/*',
  'filters.example.property': 'status = done',
  'filters.example.text': 'meeting',
  'filters.example.priority': '1',
  'filters.example.lastEdited': 'this week',
  'filters.example.dateNear': 'today',
  'filters.example.dateBefore': 'before a date',
  'filters.example.dateAfter': 'after a date',
  'filters.example.page': 'a page',

  // Translators: phone, on Pages, Search and Graph: the button that opens the sheet with the
  // view's filters, and the sheet's title. {{count}} = how many filters are switched on.
  'filters.title': 'Filters',
  'filters.titleWithCount_one': 'Filters, {{count}} active',
  'filters.titleWithCount_other': 'Filters, {{count}} active',
}
