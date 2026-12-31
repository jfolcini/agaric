/**
 * i18n namespace: page-browser
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const pageBrowser: Record<string, string> = {
  // Translators: Pages view: "New Page" is the header button that opens the New page dialog; the
  // two other strings are the empty state of the list (the second when journal pages are hidden by
  // the default filter).
  'pageBrowser.newPage': 'New page',
  'pageBrowser.noPages': 'No pages yet.',
  // True with or without journal pages: the default chip hides them.
  'pageBrowser.noPagesOutsideJournal': 'No pages outside the journal yet.',

  // Translators: Pages view: button in the empty state; "Untitled" is the fallback title of a page
  // with no title; "Load more" is the button at the bottom of the list.
  'pageBrowser.createFirst': 'Create your first page',
  'pageBrowser.untitled': 'Untitled',
  'pageBrowser.loadMore': 'Load more',

  // Translators: Pages view errors: toasts when the list cannot load or a page cannot be deleted;
  // the create errors and "Loading spaces…" appear in the New page dialog. {{error}} = a raw
  // technical error message.
  'pageBrowser.loadFailed': "Couldn't load your pages",
  'pageBrowser.createFailed': "Couldn't create the page: {{error}}",
  'pageBrowser.createBusy': "Couldn't create the page. Agaric is busy; try again in a moment.",
  'pageBrowser.duplicateName': 'A page with that name already exists.',
  'pageBrowser.deleteFailed': 'Failed to delete page: {{error}}',
  'pageBrowser.spaceNotReady': 'Loading spaces\u2026 try again in a moment',

  // Translators: Pages view search box (placeholder and aria-label), its empty state, and a button
  // offering to create a page with the typed name (also in the command palette). {{name}} = the
  // typed text; use the quotation marks of your language.
  'pageBrowser.searchPlaceholder': 'Search pages...',
  'pageBrowser.noMatches': 'No matching pages',
  'pageBrowser.createPageNamed': 'Create page \u201C{{name}}\u201D',
  // Translators: Pages view: stands in place of Create page when the typed text is a journal
  // day that has a page; {{name}} = the day, such as Fri, Nov 20, 2026.
  'pageBrowser.openPageNamed': 'Open \u201C{{name}}\u201D',

  // Translators: Pages view header: the page count next to the search box. {{count}} = number of
  // pages; while searching, {{loaded}} of {{total}} pages match; with filters only, {{count}}
  // matching pages.
  'pageBrowser.countAll_one': '{{count}} page',
  'pageBrowser.countAll_other': '{{count}} pages',
  'pageBrowser.countFiltered': '{{loaded}} of {{total}} matching',
  // Chips active without a text query: numerator and
  // denominator must share a basis, so show just the filtered total
  // ("312 matching pages") instead of "loaded of total".
  'pageBrowser.countMatching_one': '{{count}} matching page',
  'pageBrowser.countMatching_other': '{{count}} matching pages',

  // Translators: Pages view header: the sort-order dropdown (aria-label), its options (short;
  // "Last opened" = pages you opened most recently), and its tooltip.
  'pageBrowser.sortLabel': 'Sort order',
  'pageBrowser.sortRecent': 'Last opened',
  'pageBrowser.sortAlphabetical': 'Alphabetical',
  'pageBrowser.sortCreated': 'Created',
  'pageBrowser.sortRecentlyModified': 'Last edited',
  'pageBrowser.sortMostLinked': 'Most linked',
  'pageBrowser.sortMostContent': 'Most content',
  'pageBrowser.sortPersistedTooltip': 'Your sort choice is saved across sessions',

  // Translators: Saved views, in the Pages view (a saved sort and set of filters) and in Advanced
  // Query (a saved query): the menu's button (also a heading in the phone menu), its menu (empty
  // state, "Save current view…" item, saveChanges = the item over it once an opened view was changed, screen-reader labels of each view's apply and delete buttons,
  // of its ⋯ button, which opens that view's own menu, and of the way back from there) and the
  // toasts after changing, deleting or restoring a view. {{name}} = a saved view's name.
  'pageBrowser.savedViews.trigger': 'Saved views',
  // Translators: Phones only: tooltip and aria-label of the "more" (⋮) button in the Pages view
  // header; "Pages" is the view name.
  'pageBrowser.moreMenu': 'More Pages options',
  'pageBrowser.savedViews.triggerActive': 'Saved views — {{name}} applied',
  'pageBrowser.savedViews.empty': 'No saved views yet',
  'pageBrowser.savedViews.saveCurrentView': 'Save current view…',
  'pageBrowser.savedViews.saveChanges': 'Save changes to {{name}}',
  'pageBrowser.savedViews.apply': 'Apply view {{name}}',
  'pageBrowser.savedViews.delete': 'Delete view {{name}}',
  'pageBrowser.savedViews.actions': 'Actions for {{name}}',
  'pageBrowser.savedViews.back': 'Back to saved views',
  'pageBrowser.savedViews.changesSaved': 'Saved changes to "{{name}}"',
  'pageBrowser.savedViews.deleted': 'Deleted view "{{name}}"',

  // Translators: Saved view errors (toasts). A view cannot be named like a date because dates
  // (YYYY-MM-DD) are journal page titles. {{name}} = the view name the user typed.
  'pageBrowser.savedViews.nameTaken':
    'A page or view named "{{name}}" already exists in this space',
  'pageBrowser.savedViews.nameIsDate': 'A view cannot be named like a date: "{{name}}"',
  'pageBrowser.savedViews.saveFailed': 'Could not save the view',
  'pageBrowser.savedViews.deleteFailed': 'Could not delete the view',

  // Translators: "Save current view" dialog: title, description, name field (placeholder and
  // label), validation errors ({{max}} = the maximum number of characters), and its Save / Cancel
  // buttons.
  'pageBrowser.savedViews.dialogTitle': 'Save current view',
  'pageBrowser.savedViews.dialogDescription':
    'Saves the current view so you can come back to it later.',
  'pageBrowser.savedViews.namePlaceholder': 'View name…',
  'pageBrowser.savedViews.nameLabel': 'Name',
  'pageBrowser.savedViews.nameEmpty': 'Enter a name for this view',
  'pageBrowser.savedViews.nameTooLong': 'Name must be {{max}} characters or fewer',
  'pageBrowser.savedViews.save': 'Save',
  'pageBrowser.savedViews.cancel': 'Cancel',

  // Translators: Pages view list: aria-label of a row's bookmark button; the list's screen-reader
  // names; section headings when bookmarked pages are listed first, and their screen-reader
  // versions. {{count}} = pages in the section.
  'pageBrowser.addBookmark': 'Bookmark page',
  'pageBrowser.removeBookmark': 'Remove page from bookmarks',
  'pageBrowser.pageList': 'Page list',
  'pageBrowser.pageListGrouped': 'Page list, grouped by bookmarked',
  'pageBrowser.bookmarksSection': 'Bookmarks',
  'pageBrowser.pagesSection': 'Pages',
  'pageBrowser.bookmarksSectionLabel_one': 'Bookmarks, {{count}} page',
  'pageBrowser.bookmarksSectionLabel_other': 'Bookmarks, {{count}} pages',
  'pageBrowser.pagesSectionLabel_one': 'Pages, {{count}} page',
  'pageBrowser.pagesSectionLabel_other': 'Pages, {{count}} pages',

  // Translators: Pages view: rows of the menu a right-click on a page opens (on a phone, a hold),
  // beside "Bookmark" and "Delete". "Select" ticks the page, on a phone only; "Copy link" copies a
  // link to the page; "Move to space…" opens a dialog listing the other spaces.
  'pageBrowser.rowMenu.select': 'Select',
  'pageBrowser.rowMenu.copyLink': 'Copy link',
  'pageBrowser.rowMenu.rename': 'Rename',
  'pageBrowser.rowMenu.moveToSpace': 'Move to space…',

  // Translators: Pages view: the menu of a folder (screen-reader label) and the dialog its "Rename"
  // opens. A folder is the shared start of page titles: "Work" of "Work/Plans".
  'pageBrowser.folderActions': 'Folder actions',
  'pageBrowser.renameFolderDialog.title': 'Rename folder',
  'pageBrowser.renameFolderDialog.description': 'The pages in it are renamed with it.',
  'pageBrowser.renameFolderDialog.name': 'Folder name',

  // Translators: Pages view: the dialogs "Rename" and "Move to space…" of a page's menu open. The
  // description: links to the page follow the new name; a page named "Work/Plans" stands in the
  // folder "Work" (translate the example, keep the slash). {{title}} = the page's title; the names
  // of the spaces follow below, a button each.
  'pageBrowser.renameDialog.title': 'Rename page',
  'pageBrowser.renameDialog.description':
    'Links to the page stay right. A slash puts it in a folder: “Work/Plans”.',
  'pageBrowser.moveDialog.title': 'Move “{{title}}” to',

  // #81 / multi-select + batch toolbar.
  // Translators: Pages view multi-select: aria-label of a row's checkbox, and the batch toolbar
  // shown while pages are selected. "Trash" is a verb here (move the selected pages to the Trash).
  // "Move to space" moves them to another space (a separate collection of pages). The pickers have
  // a placeholder; Move confirms, Cancel closes the picker.
  'pageBrowser.select.toggle': 'Select page',
  'pageBrowser.select.selectAll': 'Select all',
  'pageBrowser.batch.trash': 'Trash',
  'pageBrowser.batch.addTag': 'Add tag',
  'pageBrowser.batch.moveToSpace': 'Move to space',
  'pageBrowser.batch.spacePlaceholder': 'Choose a space…',
  'pageBrowser.batch.confirmMove': 'Move',
  'pageBrowser.batch.cancel': 'Cancel',

  // Translators: Batch toolbar, moving the selected pages to the Trash: toasts, the confirmation
  // dialog (title, body, confirm button). {{count}} = number of pages.
  // retryNoSelection appears when Retry is pressed after the selection was cleared.
  'pageBrowser.batch.trashed_one': 'Moved {{count}} page to Trash',
  'pageBrowser.batch.trashed_other': 'Moved {{count}} pages to Trash',
  'pageBrowser.batch.trashFailed': 'Failed to trash the selected pages',
  // Retry on the trash-failure toast re-opens the confirm, which
  // needs a selection to confirm. Say so rather than doing nothing silently.
  'pageBrowser.batch.retryNoSelection': 'Nothing selected — select the pages again to retry',
  'pageBrowser.batch.trashConfirmTitle_one': 'Move {{count}} page to the Trash?',
  'pageBrowser.batch.trashConfirmTitle_other': 'Move {{count}} pages to the Trash?',

  // Translators: Batch toolbar: toasts after tagging or moving the selected pages ({{count}} =
  // number of pages), and the disabled item shown when a picker has nothing to offer.
  'pageBrowser.batch.tagged_one': 'Tagged {{count}} page',
  'pageBrowser.batch.tagged_other': 'Tagged {{count}} pages',
  'pageBrowser.batch.addTagFailed': 'Failed to tag the selected pages',
  'pageBrowser.batch.moved_one': 'Moved {{count}} page',
  'pageBrowser.batch.moved_other': 'Moved {{count}} pages',
  'pageBrowser.batch.moveFailed': 'Failed to move the selected pages',
  'pageBrowser.batch.noSpaces': 'No other spaces to move to',

  // Translators: Batch toolbar: button that bookmarks the selected pages or removes their
  // bookmarks, and its longer tooltip and aria-label.
  'pageBrowser.batch.bookmark': 'Bookmark',
  'pageBrowser.batch.removeBookmark': 'Remove bookmark',
  'pageBrowser.batch.bookmarkSelected': 'Bookmark the selected pages',
  'pageBrowser.batch.removeBookmarkSelected': 'Remove the selected pages from bookmarks',

  // Bulk set-property picker.
  // Translators: Batch toolbar: "Set property" button and its pickers (property, value, date:
  // placeholders and aria-labels). "Set" applies the value; "Clear" is the first option of the
  // value list and removes the value.
  'pageBrowser.batch.setProperty': 'Set property',
  'pageBrowser.batch.propertyPlaceholder': 'Choose a property…',
  'pageBrowser.batch.valuePlaceholder': 'Choose a value…',
  'pageBrowser.batch.datePlaceholder': 'Choose a date',
  'pageBrowser.batch.confirmSetProperty': 'Set',
  'pageBrowser.batch.clearValue': 'Clear',

  // Translators: Batch toolbar property picker: names of the properties it can set, then the
  // options of the task state (To-do / Doing / Done are task states, not verbs) and of the
  // priority.
  'pageBrowser.batch.propTodoState': 'To-do state',
  'pageBrowser.batch.propPriority': 'Priority',
  'pageBrowser.batch.propDueDate': 'Due date',
  'pageBrowser.batch.propScheduledDate': 'Scheduled date',
  'pageBrowser.batch.todoTodo': 'To-do',
  'pageBrowser.batch.todoDoing': 'Doing',
  'pageBrowser.batch.todoDone': 'Done',
  'pageBrowser.batch.priorityHigh': 'High',
  'pageBrowser.batch.priorityMedium': 'Medium',
  'pageBrowser.batch.priorityLow': 'Low',

  // Translators: Batch toolbar: toasts after setting a property on the selected pages. {{count}} =
  // number of pages.
  'pageBrowser.batch.propertySet_one': 'Updated {{count}} page',
  'pageBrowser.batch.propertySet_other': 'Updated {{count}} pages',
  'pageBrowser.batch.setPropertyFailed': 'Failed to update the selected pages',

  // Translators: Pages view: screen-reader announcement after "Load more" adds pages. {{count}} =
  // pages added.
  'pageBrowser.loadedMorePages_one': 'Loaded {{count}} more page',
  'pageBrowser.loadedMorePages_other': 'Loaded {{count}} more pages',

  // Translators: The muted line at the very bottom of a page, joined with " · ", e.g. "120 words ·
  // 14 blocks · Created Jun 17, 2026". {{date}} = a localized date; "Created {{date}}" is also the
  // tooltip of a date shown next to pages that share a title.
  'metadata.wordCount_one': '{{count, number}} word',
  'metadata.wordCount_other': '{{count, number}} words',
  'metadata.blockCount_one': '{{count, number}} block',
  'metadata.blockCount_other': '{{count, number}} blocks',
  'metadata.created': 'Created {{date}}',

  // PageRow metadata badges
  // Translators: Pages view row: screen-reader text for the icons after a page title. inbound =
  // links from other pages; children = blocks on the page; {{relative}} = a short time like "3 days
  // ago", "now" or the word "never" (lowercase, shown when there is no date).
  'pageBrowser.metadata.inbound_one': '{{count}} incoming link',
  'pageBrowser.metadata.inbound_other': '{{count}} incoming links',
  'pageBrowser.metadata.children_one': '{{count}} child block',
  'pageBrowser.metadata.children_other': '{{count}} child blocks',
  'pageBrowser.metadata.lastModified': 'Last modified {{relative}}',
  'pageBrowser.metadata.never': 'never',

  // Compound-filter chip-row + Add-Filter popover
  // Translators: Filter chips of the Pages view and Advanced Query: the "Add filter" button and its
  // popover (aria-label, warning when many filters are set), the screen-reader names of the chip
  // list and of each chip and its remove (x) button. {{label}} = a chip's text, like "tag: work".
  'pageBrowser.filter.appliedFiltersLabel': 'Active filters',
  'pageBrowser.filter.filterGroup': 'Filter: {{label}}',
  'pageBrowser.filter.removeFilter': 'Remove filter {{label}}',
  'pageBrowser.filter.aboutFilter': 'About the {{label}} filter',
  'pageBrowser.filter.manyFiltersWarning': 'Many filters can slow the view.',

  // Translators: Add filter menu: the kinds of filter (its rows). "Empty page" = a page with a title
  // but no content. The last four are also the text of their chip once added.
  'pageBrowser.filter.facetTag': 'Tag',
  'pageBrowser.filter.facetPath': 'Page path',
  'pageBrowser.filter.facetHasProperty': 'Has property',
  'pageBrowser.filter.facetPriority': 'Priority',
  'pageBrowser.filter.facetOrphan': 'No links in or out',
  'pageBrowser.filter.facetStub': 'Empty page',
  'pageBrowser.filter.facetHasNoInboundLinks': 'No incoming links',
  'pageBrowser.filter.facetExcludeJournalPages': 'Exclude journal pages',

  // Translators: Add filter popover, "Last edited": choices for how recently a page was
  // edited; also the text of the chip once added.
  'pageBrowser.filter.lastEdited.today': 'Edited today',
  'pageBrowser.filter.lastEdited.thisWeek': 'Edited this week',
  'pageBrowser.filter.lastEdited.thisMonth': 'Edited this month',
  'pageBrowser.filter.lastEdited.older': 'Edited long ago',

  // Translators: "Has property" filter form: the fields' labels.
  'pageBrowser.filter.propertyKeyPlaceholder': 'Property key',
  'pageBrowser.filter.propertyValuePlaceholder': 'Value',

  // Property predicate op selector + path exclude toggle.
  // Translators: "Has property" filter editor: "Comparison" is the aria-label of the operator
  // dropdown; the options read as a sentence between a property name and a value, e.g.
  // "status is not done", so they start lowercase.
  'pageBrowser.filter.propertyOpLabel': 'Comparison',
  'pageBrowser.filter.propertyOpEq': 'is',
  'pageBrowser.filter.propertyOpNe': 'is not',
  // The six comparison operators the advanced surface adds
  // on top of the Pages browser's classic Eq/Ne/Exists/NotExists.
  'pageBrowser.filter.propertyOpLt': 'is less than',
  'pageBrowser.filter.propertyOpLte': 'is at most',
  'pageBrowser.filter.propertyOpGt': 'is greater than',
  'pageBrowser.filter.propertyOpGte': 'is at least',
  'pageBrowser.filter.propertyOpContains': 'contains',
  'pageBrowser.filter.propertyOpStartsWith': 'starts with',
  'pageBrowser.filter.propertyOpExists': 'exists',
  'pageBrowser.filter.propertyOpNotExists': "doesn't exist",

  // The Ref-valued property picker's "you picked this page" readout.
  // Translators: "Has property" filter editor: {{title}} = the page picked as the value; then a
  // checkbox in the "Page path" editor that turns the filter into an exclusion.
  'pageBrowser.filter.propertyRefSelected': 'Selected: {{title}}',
  'pageBrowser.filter.pathExcludeLabel': 'Exclude matching pages',

  // Translators: Filter chip text: very short, lowercase. {{tag}} = a tag name; {{pattern}} = a
  // path pattern like "Projects/*"; {{key}} = a property name ("has:" / "no:" = the page has /
  // lacks that property). summaryProperty reads "<property> <operator> <value>", e.g.
  // "status = done"; reorder the placeholders if your language needs it.
  'pageBrowser.filter.summaryTag': 'tag: {{tag}}',
  'pageBrowser.filter.summaryPath': 'path: {{pattern}}',
  'pageBrowser.filter.summaryPathExclude': 'not path: {{pattern}}',
  'pageBrowser.filter.summaryHasProperty': 'has: {{key}}',
  'pageBrowser.filter.summaryNotHasProperty': 'no: {{key}}',
  'pageBrowser.filter.summaryProperty': '{{key}} {{op}} {{value}}',

  // The `{{op}}` slot above. The six ordered/equality operators
  // render as their maths glyph (`= ≠ < ≤ > ≥`), which needs no catalog entry;
  // `Contains` / `StartsWith` are WORDS, so they get their own keys rather than
  // hardcoded English. SEPARATE from `propertyOpContains` / `propertyOpStartsWith`
  // above: those are the <select> option labels, which read as a sentence
  // fragment for the operator ("is less than"), whereas the chip is a compact
  // infix. Sharing one key would silently retitle the chip the day the option
  // label is reworded.
  // Translators: Inserted as {{op}} in pageBrowser.filter.summaryProperty, e.g.
  // "title contains plan"; other operators show as symbols like = ≠ < ≥.
  'pageBrowser.filter.summaryPropertyOpContains': 'contains',
  'pageBrowser.filter.summaryPropertyOpStartsWith': 'starts with',

  // Translators: More filter chip text: {{days}} = a number and "d" abbreviates days; {{start}} /
  // {{end}} = dates as YYYY-MM-DD; "this space" = the current space; {{priority}} = priority levels
  // like "1, 2"; summaryUnknown is the fallback text of a chip the app cannot describe.
  'pageBrowser.filter.summaryLastEditedRolling': 'edited ≤ {{days}}d',
  'pageBrowser.filter.summaryLastEditedRange': 'edited {{start}}…{{end}}',
  'pageBrowser.filter.summarySpace': 'this space',
  'pageBrowser.filter.summaryPriority': 'priority {{priority}}',
  'pageBrowser.filter.summaryPriorityExclude': 'priority not: {{values}}',
  'pageBrowser.filter.summaryPriorityNone': 'none',
  'pageBrowser.filter.summaryUnknown': 'filter',

  // A11y: live-region announcements + facet descriptions
  // Translators: Screen-reader announcements when filters change, spoken after the action.
  // {{label}} = a chip's text like "tag: work"; the results count ({{count}}) is spoken right after
  // the added / removed message.
  'pageBrowser.filter.announceAdded': 'Filter added: {{label}}.',
  'pageBrowser.filter.announceRemoved': 'Filter removed: {{label}}.',
  'pageBrowser.filter.announceResults_one': '{{count}} result.',
  'pageBrowser.filter.announceResults_other': '{{count}} results.',
  // Clear-all of N chips announces a single dedicated
  // message (a per-chip `.find()` would announce only the first removed).
  'pageBrowser.filter.announceCleared': 'Cleared all filters.',

  // The backend rejects a malformed/disallowed compound
  // filter with an `InvalidFilter`-coded validation error; surface a specific
  // toast instead of the generic "Failed to load pages".
  // Translators: Error toast when a filter is rejected and not applied.
  'pageBrowser.filter.invalidFilter': 'That filter is invalid and was not applied.',

  // Translators: the explanation behind the ⓘ of three filter chips: "No links in or out", "Empty
  // page" and "No incoming links", where the page may still link out itself.
  'pageBrowser.filter.facetOrphanDesc': 'Nothing links to this page, and it links to nothing.',
  'pageBrowser.filter.facetStubDesc': 'A titled page with no content blocks.',
  'pageBrowser.filter.facetHasNoInboundLinksDesc':
    'Nothing links to this page (it may still link out).',
  // Translators: Add filter menu: one line above a filter's form, saying what it finds. The path
  // and property ones are read for pages and for blocks, so they name neither. "Last edited" is a
  // row of the menu.
  'pageBrowser.filter.facetTagDesc': 'Pages with this tag.',
  'pageBrowser.filter.facetTagBlocksDesc': 'Blocks with this tag.',
  'pageBrowser.filter.facetPathDesc': 'Compares the path of the page. * stands for any text.',
  'pageBrowser.filter.facetHasPropertyDesc': 'Compares the value of a property.',
  'pageBrowser.filter.lastEditedGroup': 'Last edited',

  // Translators: Add filter menu, Query only: more rows, and the line above some of their forms. State = a task state like TODO or DONE; a parent is the block a block is
  // nested under.
  'pageBrowser.filter.facetState': 'State',
  'pageBrowser.filter.facetBlockType': 'Block type',
  'pageBrowser.filter.facetDueDate': 'Due date',
  'pageBrowser.filter.facetScheduled': 'Scheduled',
  'pageBrowser.filter.facetCreated': 'Created',
  // Relational facets (links-to / linked-from / has-parent-matching).
  'pageBrowser.filter.facetLinksTo': 'Links to',
  'pageBrowser.filter.facetLinksToDesc': 'Blocks with an outgoing link to a page.',
  'pageBrowser.filter.facetLinkedFrom': 'Linked from',
  'pageBrowser.filter.facetLinkedFromDesc': 'Blocks with an incoming link from a page.',
  'pageBrowser.filter.facetOnPage': 'On a page that…',
  'pageBrowser.filter.facetOnPageDesc':
    'Blocks on a page that passes a filter: every task on pages tagged client.',
  'pageBrowser.filter.facetLinksToMatching': 'Links to a page that…',
  'pageBrowser.filter.facetLinksToMatchingDesc':
    'Blocks with a link to a page that passes a filter.',
  'pageBrowser.filter.facetLinkedFromMatching': 'Linked from a page that…',
  'pageBrowser.filter.facetLinkedFromMatchingDesc': 'Blocks that a page passing a filter links to.',
  'pageBrowser.filter.facetPropertyMatching': 'Property is a page that…',
  'pageBrowser.filter.facetPropertyMatchingDesc':
    'Blocks whose property holds a page that passes a filter: every book whose author is French.',
  'pageBrowser.filter.facetBelow': 'Has a block below that…',
  'pageBrowser.filter.facetBelowDesc':
    'Blocks with a block under them, at any depth, that passes a filter. Turned around with NOT: every project with no open task.',
  'pageBrowser.filter.facetHasParentMatching': 'Has parent matching',
  'pageBrowser.filter.facetHasParentMatchingDesc': 'Blocks whose parent satisfies a nested filter.',

  // Relational editor labels.
  // Translators: Query's filter forms: search placeholders and empty states of the page and tag pickers, and the
  // message "Has parent matching" shows while it has no condition.
  'pageBrowser.filter.linkPickPage': 'Pick a page…',
  'pageBrowser.filter.linkSearchPages': 'Search pages',
  'pageBrowser.filter.linkNoPages': 'No matching pages',
  'pageBrowser.filter.matcherEmpty': 'Add at least one condition.',

  // Relational chip summaries.
  // Translators: Filter chip text, lowercase: {{target}} / {{source}} = a page title; {{matcher}}
  // = the filter it holds, written out.
  'pageBrowser.filter.summaryLinksTo': 'links to {{target}}',
  'pageBrowser.filter.summaryLinkedFrom': 'linked from {{source}}',
  'pageBrowser.filter.summaryLinksToMatching': 'links to a page that: {{matcher}}',
  'pageBrowser.filter.summaryLinkedFromMatching': 'linked from a page that: {{matcher}}',
  'pageBrowser.filter.summaryPropertyMatching': '{{key}} is a page that: {{matcher}}',
  'pageBrowser.filter.summaryBelow': 'has below: {{matcher}}',
  'pageBrowser.filter.summaryHasParentMatching': 'parent: {{matcher}}',
  'pageBrowser.filter.summaryOnPage': 'on a page that: {{matcher}}',

  // Editor field labels.
  // Translators: Advanced filter editors: the State editor (heading of the task-state checkboxes, a
  // checkbox for blocks with no state, a checkbox that inverts the filter) and the Block type
  // editor. Block types: Content = an ordinary text block, Page, Tag, Todo = a task; also used as
  // group headings in Advanced Query results.
  'pageBrowser.filter.stateValuesLabel': 'States',
  'pageBrowser.filter.stateIsNullLabel': 'No state (unset)',
  'pageBrowser.filter.excludeLabel': 'Exclude matching blocks',
  'pageBrowser.filter.blockTypeValuesLabel': 'Block types',
  'pageBrowser.filter.blockType.content': 'Content',
  'pageBrowser.filter.blockType.page': 'Page',
  'pageBrowser.filter.blockType.tag': 'Tag',
  'pageBrowser.filter.blockType.todo': 'Todo',

  // Date predicate operator labels.
  // Translators: Due date / Scheduled / Created filter editors: "Condition" is the aria-label of
  // the operator dropdown, whose options are read after the filter name, e.g.
  // "Due date before <date>", so they start lowercase; then the labels of the date fields.
  'pageBrowser.filter.dateOpLabel': 'Condition',
  'pageBrowser.filter.dateOpIsNull': 'is unset',
  'pageBrowser.filter.dateOpBefore': 'before',
  'pageBrowser.filter.dateOpAfter': 'after',
  'pageBrowser.filter.dateOpOnOrBefore': 'on or before',
  'pageBrowser.filter.dateOpOnOrAfter': 'on or after',
  'pageBrowser.filter.dateOpOn': 'on',
  'pageBrowser.filter.dateOpBetween': 'between',
  'pageBrowser.filter.dateLabel': 'Date',
  'pageBrowser.filter.dateFromLabel': 'From date',
  'pageBrowser.filter.dateToLabel': 'To date',
  'pageBrowser.filter.createdAfterLabel': 'Created after',
  'pageBrowser.filter.createdBeforeLabel': 'Created before',

  // Chip summaries for the advanced facets.
  // Translators: Filter chip text, lowercase. {{values}} = a comma-separated list: task states like
  // "TODO, DOING" or block types like "content, page"; "none" is added to the state list for blocks
  // with no state. The due / scheduled words are inserted as {{prefix}} in the strings below.
  'pageBrowser.filter.summaryState': 'state: {{values}}',
  'pageBrowser.filter.summaryStateExclude': 'state not: {{values}}',
  'pageBrowser.filter.summaryStateNone': 'none',
  'pageBrowser.filter.summaryBlockType': 'type: {{values}}',
  'pageBrowser.filter.summaryBlockTypeExclude': 'type not: {{values}}',
  'pageBrowser.filter.summaryDuePrefix': 'due',
  'pageBrowser.filter.summaryScheduledPrefix': 'scheduled',

  // Translators: Date filter chip text. {{prefix}} = "due" or "scheduled" (the two words above);
  // {{date}}, {{from}}, {{to}} = dates as YYYY-MM-DD; {{word}} = a day by name ("this week"). Keep
  // the symbols < > ≤ ≥ = and the "…" range.
  'pageBrowser.filter.summaryDateIsNull': '{{prefix}} unset',
  'pageBrowser.filter.summaryDateBefore': '{{prefix}} < {{date}}',
  'pageBrowser.filter.summaryDateAfter': '{{prefix}} > {{date}}',
  'pageBrowser.filter.summaryDateOnOrBefore': '{{prefix}} ≤ {{date}}',
  'pageBrowser.filter.summaryDateOnOrAfter': '{{prefix}} ≥ {{date}}',
  'pageBrowser.filter.summaryDateOn': '{{prefix}} = {{date}}',
  'pageBrowser.filter.summaryDateWord': '{{prefix}}: {{word}}',
  'pageBrowser.filter.summaryDateBetween': '{{prefix}} {{from}}…{{to}}',

  // Translators: Created filter chip text, lowercase. {{date}}, {{after}}, {{before}} = dates as
  // YYYY-MM-DD; "…" marks the range.
  'pageBrowser.filter.summaryCreatedAfter': 'created after {{date}}',
  'pageBrowser.filter.summaryCreatedBefore': 'created before {{date}}',
  'pageBrowser.filter.summaryCreatedBetween': 'created {{after}}…{{before}}',
}
