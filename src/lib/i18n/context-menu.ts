/**
 * i18n namespace: context-menu
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const contextMenu: Record<string, string> = {
  // Translators: block context menu (opened by right-click or long-press on a block). With several
  // blocks selected these items act on all of them; {{count}} = number of selected blocks,
  // {{state}} = a task state such as "To do".
  'contextMenu.delete': 'Delete',
  'contextMenu.deleteSelected': 'Delete {{count}} selected',
  'contextMenu.cycleTodoSelected': 'Cycle task state',
  'contextMenu.setTodoSelected': 'Set task state to {{state}}',
  'contextMenu.clearTodoSelected': 'Clear task state',
  'contextMenu.cyclePrioritySelected': 'Cycle priority',

  // Translators: block context menu items. "Move & arrange" expands a sub-list: Indent / Dedent
  // (one level deeper / shallower in the outline), Move Up / Down, Merge (into the block above).
  // Collapse / Expand hide / show the nested children; "History" lists this block's past edits.
  'contextMenu.indent': 'Indent',
  'contextMenu.dedent': 'Dedent',
  'contextMenu.moveUp': 'Move up',
  'contextMenu.moveDown': 'Move down',
  'contextMenu.moveToPage': 'Move to page…',
  'contextMenu.merge': 'Merge with previous',
  // Translators: follow the key in the menu row: Backspace deletes a block "(when empty)", and merges
  // it with the one above when the caret is "(at start)".
  'contextMenu.whenEmpty': '(when empty)',
  'contextMenu.atStart': '(at start)',
  'contextMenu.moveArrange': 'Move & arrange',
  'contextMenu.collapse': 'Collapse',
  'contextMenu.expand': 'Expand',
  'contextMenu.history': 'History',
  // Translators: screen-reader name of the block context menu, and its title on phones.
  'contextMenu.blockActions': 'Block actions',

  // Translators: block context menu item that steps the task state; it shows the change it will
  // make. TODO, DOING, DONE, CANCELLED are task keywords typed in notes: keep them as is.
  // "Clear" = no task state.
  'contextMenu.todoToDoing': 'TODO → DOING',
  'contextMenu.doingToDone': 'DOING → DONE',
  'contextMenu.doneToCancelled': 'DONE → CANCELLED',
  'contextMenu.cancelledToClear': 'CANCELLED → Clear',
  'contextMenu.setTodo': 'Set as TODO',
  // Translators: block context menu item that opens the date picker for the block's due date.
  'contextMenu.dueDate': 'Due date…',
  // Translators: block context menu item on a phone (verb): starts a selection of blocks with this one.
  'contextMenu.select': 'Select',

  // Translators: block context menu item that steps the task priority (1 = highest); it shows the
  // change it will make. "Clear" = no priority.
  'contextMenu.priority1To2': 'Priority 1 → 2',
  'contextMenu.priority2To3': 'Priority 2 → 3',
  'contextMenu.priority3ToClear': 'Priority 3 → Clear',
  'contextMenu.setPriority1': 'Set priority 1',

  // Translators: block context menu items. "Properties..." opens the BlockPropertyDrawer (side
  // panel of the block's typed fields); "Zoom in" shows only this block and its children.
  'contextMenu.properties': 'Properties...',
  'contextMenu.zoomIn': 'Zoom in',
  'contextMenu.duplicate': 'Duplicate',

  // Translators: actions on a web link (URL) in a block: a button in the link's pop-up toolbar, a
  // block context menu item, and the toasts after copying.
  'contextMenu.openLink': 'Open link',
  'contextMenu.copyUrl': 'Copy URL',
  'contextMenu.urlCopied': 'URL copied to clipboard',
  'contextMenu.copyUrlFailed': 'Failed to copy URL',

  // Translators: "Copy as" opens the block context menu's other forms of a copy: a reference (a
  // link other blocks can show) to this block or to its page, the block without its children, and
  // the "Plain text" and "Markdown" of 'toolbar.plainText' and 'referenceSheet.markdown.title';
  // then the toasts after copying a reference, and the one when that fails.
  'contextMenu.copyAs': 'Copy as',
  'contextMenu.copyBlockRef': 'Block reference',
  'contextMenu.copyPageRef': 'Page reference',
  'contextMenu.blockRefCopied': 'Block reference copied to clipboard',
  'contextMenu.pageRefCopied': 'Page reference copied to clipboard',
  'contextMenu.copyRefFailed': 'Failed to copy reference',
  'contextMenu.copyBlockContent': 'This block only',

  // Translators: generic error toast when a menu or toolbar action fails.
  'contextMenu.actionFailed': 'Action failed',

  // Translators: block and page title menus, and a canvas card's: opens the emoji picker.
  'contextMenu.insertEmoji': 'Insert emoji…',

  // Translators: "Turn into" submenu that changes a block's type (block context menu,
  // FormattingToolbar, Edit as Markdown toolbar), then the type names; "Text" = a plain paragraph.
  'contextMenu.turnInto': 'Turn into',
  'contextMenu.turnIntoType.paragraph': 'Text',
  'contextMenu.turnIntoType.h1': 'Heading 1',
  'contextMenu.turnIntoType.h2': 'Heading 2',
  'contextMenu.turnIntoType.h3': 'Heading 3',
  'contextMenu.turnIntoType.quote': 'Quote',
  'contextMenu.turnIntoType.code': 'Code block',
  'contextMenu.turnIntoType.numberedList': 'Ordered list',
  'contextMenu.turnIntoType.bulletList': 'Bullet list',
  'contextMenu.turnIntoType.callout': 'Callout',
  'contextMenu.turnIntoType.page': 'Page',
}
