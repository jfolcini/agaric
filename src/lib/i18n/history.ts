/**
 * i18n namespace: history / trash / undo / redo / diff / compaction.
 *
 * Flat dotted keys merged into the `en.translation` resource by
 * `src/lib/i18n/index.ts`. Do not import this file directly from app
 * code; use `t('namespace.key')` via the index.
 */

export const history: Record<string, string> = {
  // Translators: Block History sheet (the side panel a block's context menu opens): its heading.
  'history.title': 'Block history',

  // Translators: Names of the kinds of change ("operation types") in the History view and the Block
  // History sheet: the chip on each entry, the items of the type filter dropdown, the terms of the
  // "What do these mean?" legend, and inserted as {{opType}} in history.selectOperationLabel. Keep
  // them short. "Restore" = brought back from the Trash; "alias" =
  // another name for a page; "Property definition" = the type a space declares for a property.
  'history.opTypeEdit': 'Edit',
  'history.opTypeCreate': 'Create',
  'history.opTypeDelete': 'Delete',
  'history.opTypeMove': 'Move',
  'history.opTypeAddTag': 'Add tag',
  'history.opTypeRemoveTag': 'Remove tag',
  'history.opTypeAddPageAlias': 'Add alias',
  'history.opTypeRemovePageAlias': 'Remove alias',
  'history.opTypeSetProperty': 'Set property',
  // Translators: a History entry's text when a list line became plain text again; a line that
  // became a list reads "Bullet list" or "Ordered list".
  'history.listStyleNone': 'No list',
  'history.opTypeDeleteProperty': 'Delete property',
  'history.opTypeSetPropertyDef': 'Property definition',
  'history.opTypeRenamePropertyKey': 'Property renamed',
  'history.opTypeRenamePropertyOption': 'Property option renamed',
  'history.opTypeRewriteProperties': 'Properties rewritten',
  'history.opTypeAddAttachment': 'Add attachment',
  'history.opTypeRemoveAttachment': 'Remove attachment',
  'history.opTypeRenameAttachment': 'Rename attachment',
  'history.opTypeRestore': 'Restore',
  'history.opTypePurge': 'Deleted for good',

  // Translators: "What do these mean?" legend popover of the history filter bar: the one-line
  // explanation shown beside each change type above. "Space" = a separate workspace of notes;
  // "soft-deleted" = moved to the Trash, still recoverable.
  'history.opTypeDescription.editBlock': 'Block content was edited',
  'history.opTypeDescription.createBlock': 'A new block was created',
  'history.opTypeDescription.deleteBlock': 'A block was moved to the Trash',
  'history.opTypeDescription.moveBlock': 'A block was moved or reordered',
  'history.opTypeDescription.addTag': 'A tag was added to a block',
  'history.opTypeDescription.removeTag': 'A tag was removed from a block',
  'history.opTypeDescription.addPageAlias': 'An alias was added to a page',
  'history.opTypeDescription.removePageAlias': 'An alias was removed from a page',
  'history.opTypeDescription.setProperty': 'A property was set on a block',
  'history.opTypeDescription.deleteProperty': 'A property was removed from a block',
  'history.opTypeDescription.setPropertyDef':
    "A space's property definition was created, changed or deleted",
  'history.opTypeDescription.renamePropertyKey':
    "A space's property was renamed, on every block that held it",
  'history.opTypeDescription.renamePropertyOption':
    "An option of a space's select property was renamed, on every block that held it",
  'history.opTypeDescription.rewriteProperties':
    "One of a space's properties was merged into another, changed type, or had the values that don't fit it removed, converted or moved",
  'history.opTypeDescription.addAttachment': 'An attachment was added to a block',
  'history.opTypeDescription.deleteAttachment': 'An attachment was removed from a block',
  'history.opTypeDescription.renameAttachment': 'An attachment was renamed',
  'history.opTypeDescription.restoreBlock': 'A block came back from the Trash',
  'history.opTypeDescription.purgeBlock': 'A block was deleted for good',

  // Translators: The ⓘ help button of the history filter bar and the popover it opens:
  // screen-reader label of the button (it also names the popover) and the popover's heading.
  // "Op" = operation, one kind of change.
  'history.opTypeLegendLabel': 'Op type legend',
  'history.opTypeLegendTitle': 'What do these mean?',

  // Translators: Empty-state messages of the Block History sheet.
  'history.selectBlockEmpty': 'Select a block to see history',
  'history.noHistoryEmpty': 'No history for this block',

  // Translators: Confirmation for putting a block's text back to an older version: dialog title and
  // its confirm button (verb).
  'history.restoreConfirmTitle': 'Restore to this version?',
  'history.restoreConfirmAction': 'Restore',

  // Translators: Text comparison ("diff") shown under an expanded history entry (History view,
  // Block History sheet): what changed between two versions of a block. A "change" here is one run
  // of edited text. noChanges: shown when nothing differs. showMore / collapse: button that reveals
  // the hidden rest of a long diff and folds it again; {{count}} = hidden changed runs.
  // hunkCounter: position read out to screen readers; {{current}} = the highlighted change,
  // {{count}} = all changes. Next / Previous: buttons that jump between changes. regionLabel:
  // screen-reader name of the diff area.
  'diff.noChanges': 'No changes',
  'diff.showMore_one': 'Show full diff (1 hidden)',
  'diff.showMore_other': 'Show full diff ({{count}} hidden)',
  'diff.collapse': 'Collapse diff',
  'diff.hunkCounter_one': '{{current}} of {{count}} change',
  'diff.hunkCounter_other': '{{current}} of {{count}} changes',
  'diff.nextHunk': 'Next change',
  'diff.prevHunk': 'Previous change',
  'diff.regionLabel': 'Diff content',

  // Translators: History filter bar (History view and Block History sheet): label before the
  // change-type dropdown, and the dropdown's first item, which shows every type.
  'history.filterLabel': 'Filter:',
  'history.allTypesOption': 'All types',

  // Translators: Toolbar shown in the History view while entries are ticked: the revert button and
  // its text while working ("Revert" = undo the selected changes), a button that unticks
  // everything, a hint where Space and Enter are keyboard keys, and a note shown while more of the
  // list is still to load. "Clear selection" is also the
  // screen-reader label of the ✕ button in the toolbar for blocks selected in a page.
  'history.revertingButton': 'Reverting...',
  'history.revertSelectedButton': 'Revert selected',
  'history.clearSelectionButton': 'Clear selection',
  'history.keyboardHint': 'Space to toggle, Enter to revert',
  'history.olderNotSelected': 'Older changes are not loaded yet, so they are not selected',

  // Translators: Button in the History view's load-error banner: try loading again.
  'history.retryButton': 'Retry',

  // Translators: One entry of the History view list. Screen-reader label of its checkbox:
  // {{opType}} = a change type such as "Edit", {{seq}} = the change's sequence number. Then the
  // button that opens the text comparison ("Diff", short), and on an entry that cannot be reverted
  // the text of its ⓘ button and that button's screen-reader
  // label.
  'history.selectOperationLabel': 'Select operation {{opType}} #{{seq}}',
  'history.diffButton': 'Diff',
  'history.nonReversibleTooltip': "Deleting for good can't be undone",
  'history.nonReversibleInfoLabel': "Why this can't be undone",

  // Translators: History view: empty-state messages (for the whole space, or for one page); the
  // header line when a page's menu opened the view on that page alone ({{title}} = the page title),
  // and the button beside it that goes back to the changes of every page. "Space" = a separate
  // workspace of notes.
  'history.emptyCurrentSpace': 'No changes in this space yet.',
  'history.emptyPage': 'No changes to this page yet.',
  'history.pageScope': 'Changes to {{title}}',
  'history.showAllPages': 'Show all pages',

  // Translators: History view: on a "Delete" row, in place of the name of the deleted page or
  // block, when it was deleted for good since and has no name any more.
  'history.deletedForGood': '(deleted for good)',

  // Translators: Trash view (deleted blocks, opened from the Sidebar): its empty state, and
  // the text shown for a deleted block that had no text, also inserted as {{content}} in
  // trash.selectItemLabel.
  'trash.emptyMessage': 'Nothing in trash. Deleted items will appear here.',
  // A line under the Trash title, and under trash.emptyMessage. {{days}} is a whole number, 90.
  'trash.retention': 'Trash deletes items for good after {{days}} days.',
  'trash.emptyContent': '(empty)',
  // Translators: Chip on each Trash row: what kind of thing was deleted.
  'trash.typeBlock': 'Block',
  'trash.typePage': 'Page',
  'trash.typeTag': 'Tag',

  // Translators: Buttons on each Trash row, with their tooltips: "Restore" puts the block back
  // where it was (also the confirm button of the restore dialogs).
  'trash.restoreTooltip': 'Restore this block from trash',
  'trash.restoreButton': 'Restore',
  'trash.purgeButton': 'Delete for good',
  'trash.purgeTooltip': 'Permanently delete (cannot be undone)',

  // Translators: Confirmation dialog after a row's "Delete for good" button: title ({{name}} = the item's
  // text or page title), body, and the confirm button, shared by the dialog for ticked rows.
  'trash.permanentlyDeleteTitle': 'Delete “{{name}}” for good?',
  'trash.permanentlyDeleteDescription': "You can't get it back.",
  'trash.deleteForGood': 'Delete for good',

  // Translators: Trash selection toolbar (shown while rows are ticked): tick every row, untick
  // every row.
  'trash.selectAllButton': 'Select all',
  'trash.deselectAllButton': 'Deselect all',

  // Translators: Confirm button of the dialog that restores every item in the Trash.
  'trash.restoreAllButton': 'Restore all',

  // Translators: Trash selection toolbar: restore the ticked rows, or delete them for good. Tooltip of the restore button: {{threshold}} = a number of items (5); restoring more
  // than that asks for confirmation first.
  'trash.restoreSelectedButton': 'Restore selected',
  'trash.restoreThresholdTooltip': 'Confirms restore for more than {{threshold}} items',
  'trash.purgeSelectedButton': 'Delete selected for good',

  // Translators: Buttons in the Trash view's header: delete everything in the trash for good, and
  // put every item back where it was.
  'trash.emptyTrashButton': 'Empty Trash',
  'trash.restoreAllHeaderButton': 'Restore all',
  'trash.moreMenu': 'More Trash options',

  // Translators: "Empty Trash" confirmation dialog: title and body. {{count}} = items. The
  // "Paginated" body is used when the number of items is not known yet; "it" = the Trash.
  'trash.emptyTrashTitle': 'Empty the Trash?',
  'trash.emptyTrashDescription_one': '{{count}} item is deleted for good.',
  'trash.emptyTrashDescription_other': '{{count}} items are deleted for good.',
  'trash.emptyTrashDescriptionPaginated': 'Everything in it is deleted for good.',

  // Translators: "Restore all" confirmation dialog: title, and the body it shares with the dialog
  // for ticked rows.
  'trash.restoreAllTitle': 'Restore everything in the Trash?',
  'trash.restoreDescription': 'Each item goes back where it was.',

  // Translators: Brief pop-up messages (toasts) after "Restore all" and "Empty Trash". {{count}} =
  // items. The "Partial" messages: an error stopped the action after {{count}} items were already
  // done.
  'trash.allRestored_one': '{{count}} item restored',
  'trash.allRestored_other': '{{count}} items restored',
  'trash.allPurged': 'Trash emptied',
  'trash.emptyTrashFailed': 'Failed to empty trash',
  // Surfaces PARTIAL progress from `PartialPurgeError`: earlier
  // chunks already committed before a later chunk failed, so this is
  // deliberately distinct copy from `emptyTrashFailed` (which implies
  // nothing happened).
  'trash.emptyTrashPartial_one':
    'Removed {{count}} item before an error interrupted emptying trash',
  'trash.emptyTrashPartial_other':
    'Removed {{count}} items before an error interrupted emptying trash',
  'trash.restoreAllFailed': 'Failed to restore all items',
  // Same chunked-commit shape as `emptyTrashPartial`: rows really came back
  // before the failing chunk, so `restoreAllFailed` would understate it.
  'trash.restoreAllPartial_one':
    'Restored {{count}} item before an error interrupted restoring all',
  'trash.restoreAllPartial_other':
    'Restored {{count}} items before an error interrupted restoring all',

  // Translators: Screen-reader labels in the Trash view: a row's checkbox ({{content}} = the
  // deleted block's text) and the whole list.
  'trash.selectItemLabel': 'Select {{content}}',
  'trash.listLabel': 'Trash items',

  // Translators: Line under each Trash row naming the page the block was deleted from: {{page}} =
  // the page title; trash.deletedPageNamed when that page is in the Trash too ({{page}} = its
  // title), trash.deletedPage when it is gone for good (both inserted as {{page}}, so lowercase).
  'trash.fromPage': 'from: {{page}}',
  'trash.deletedPage': 'a deleted page',
  'trash.deletedPageNamed': '{{page}} (deleted)',

  // Translators: Toasts after restoring the ticked Trash rows or deleting them for good.
  // {{count}} = blocks. batchPurgeStale: the list was outdated, so nothing was deleted and
  // the list was reloaded.
  'trash.batchRestored_one': '{{count}} block restored',
  'trash.batchRestored_other': '{{count}} blocks restored',
  'trash.batchPurged_one': '{{count}} block permanently deleted',
  'trash.batchPurged_other': '{{count}} blocks permanently deleted',
  'trash.batchRestoreFailed': 'Failed to restore selected blocks',
  'trash.batchPurgeFailed': "Couldn't delete the selected items",
  // `purge_blocks_by_ids` rejected the batch because the trash
  // listing this selection came from is stale (a restore landed elsewhere
  // between the listing render and this purge). Distinct from the generic
  // `batchPurgeFailed` above: a retry with the same selection fails
  // identically until the listing is refreshed, which this path now does.
  'trash.batchPurgeStale': 'The trash listing was out of date and has been refreshed',

  // Translators: Title of the confirmation for deleting the ticked Trash rows for good; {{count}} = items.
  'trash.batchPurgeTitle_one': 'Delete {{count}} item for good?',
  'trash.batchPurgeTitle_other': 'Delete {{count}} items for good?',

  // Translators: Title of the confirmation for restoring many ticked Trash rows; {{count}} = items.
  'trash.batchRestoreConfirmTitle_one': 'Restore {{count}} item?',
  'trash.batchRestoreConfirmTitle_other': 'Restore {{count}} items?',

  // Translators: under the Trash title: a line, then the button that opens the list of past edits.
  'trash.editHistoryHint': 'Changed something rather than deleted it? See every edit.',
  'trash.editHistoryButton': 'Edit history',
  // Translators: Screen-reader name of the whole Trash view.
  'trash.regionLabel': 'Trash',

  // Translators: Trash filter box: placeholder (also its screen-reader label), the count shown while filtering ({{filtered}} =
  // matching items, {{total}} = all listed items), the empty states when nothing matches ({{count}}
  // = items listed so far, more not loaded yet), and a button that empties the filter box.
  'trash.filterPlaceholder': 'Search the Trash',
  'trash.showingCount': 'Showing {{filtered}} of {{total}} deleted items',
  'trash.noMatchMessage': 'No matching deleted items',
  // The filter runs in memory over the loaded pages only, so with more pages
  // behind "Load more" a no-match can just mean "not on this page".
  'trash.noMatchLoadedMessage_one': 'No matching deleted items ({{count}} loaded, more available)',
  'trash.noMatchLoadedMessage_other':
    'No matching deleted items ({{count}} loaded, more available)',
  'trash.clearFilter': 'Clear filter',

  // Translators: Chip on a Trash row: the number of child blocks deleted together with it
  // ({{count}}). Very short.
  'trash.itemsInBatch_one': '+{{count}} block',
  'trash.itemsInBatch_other': '+{{count}} blocks',

  // Translators: Brief pop-up messages (toasts) after undo (Ctrl+Z) or redo (Ctrl+Y) of page
  // changes, outside text editing. nothingInView: Ctrl+Z or Ctrl+Y in the Journal or on a page when nothing was
  // changed, or undone, since that view was opened. nothingLeft: every change made since the page
  // was opened is undone already; its button openHistory opens the page's history.
  // batchUnavailable: an undo of several changes at once failed.
  'undo.nothingInView': 'Nothing to undo or redo in this view.',
  'undo.nothingLeft': 'Nothing left to undo from this visit.',
  'undo.openHistory': 'Open history',
  'undo.undoneMessage': 'Undone',
  'undo.undoFailedMessage': 'Undo failed',
  'undo.redoneMessage': 'Redone',
  'undo.redoFailedMessage': 'Redo failed',
  // The grouped undo is a single atomic IPC; when it fails, NOTHING
  // was undone (the pre-2190 string claimed a single-op fallback that no
  // longer exists).
  'undo.batchUnavailable': 'Undo failed; nothing was undone.',
  // Translators: undo.otherPageFirst answers an undo of a change that spans two pages, such as two days of the journal.
  'undo.otherPageFirst': 'Undo the newer change on the other page first',

  // Translators: Toast after an undo, naming the kind of change that was undone ("Undid" = undo was
  // applied to). Shown briefly; keep it short. "Alias" = another name for a page.
  // `undo.named` puts the changed block's first line after it, also after a redo: {{what}} is one of
  // these texts.
  'undo.named': '{{what}}: “{{text}}”',
  // Translators: undo.deleted is the message after one block or page is deleted, with an Undo button;
  // {{text}} = its first line or its title.
  'undo.deleted': 'Deleted “{{text}}”',
  // Translators: undo.stale answers a press of the message's Redo or Undo button that came after another change.
  'undo.stale': 'The page has changed since, so that is no longer possible',
  'undo.changes_one': 'Undid {{count}} change',
  'undo.changes_other': 'Undid {{count}} changes',
  'undo.op.createBlock': 'Undid create block',
  'undo.op.editBlock': 'Undid edit',
  'undo.op.deleteBlock': 'Undid delete',
  'undo.op.restoreBlock': 'Undid restore',
  'undo.op.moveBlock': 'Undid move',
  'undo.op.setProperty': 'Undid property change',
  'undo.op.deleteProperty': 'Undid property change',
  'undo.op.setDate': 'Undid date change',
  'undo.op.setState': 'Undid task state change',
  'undo.op.setPriority': 'Undid priority change',
  'undo.op.addTag': 'Undid tag',
  'undo.op.removeTag': 'Undid tag',
  'undo.op.addAttachment': 'Undid attachment',
  'undo.op.deleteAttachment': 'Undid attachment',
  // Reached via `undo.op.${snakeToCamel(reversed_op_type)}` in
  // `useUndoShortcuts.performPageUndo`; without it the rename fell back to
  // the generic "Undone".
  'undo.op.renameAttachment': 'Undid attachment rename',
  'undo.op.addPageAlias': 'Undid alias',
  'undo.op.removePageAlias': 'Undid alias',
  // Translators: on a canvas page: a card's size, or its shape or colour; the arrow between two
  // cards, its line or colour, its label, its deletion; a card just added.
  'undo.op.resizeCard': 'Undid resize',
  'undo.op.styleCard': 'Undid card style',
  'undo.op.connectCards': 'Undid connector',
  'undo.op.styleConnector': 'Undid connector style',
  'undo.op.labelConnector': 'Undid connector label',
  'undo.op.deleteConnector': 'Undid connector delete',
  'undo.op.newCard': 'Undid new card',

  // Translators: Toast after a redo, naming the kind of change that was redone ("Redid" = redo was
  // applied to). Shown briefly; keep it short. "Alias" = another name for a page.
  'redo.changes_one': 'Redid {{count}} change',
  'redo.changes_other': 'Redid {{count}} changes',
  'redo.op.createBlock': 'Redid create block',
  'redo.op.editBlock': 'Redid edit',
  'redo.op.deleteBlock': 'Redid delete',
  'redo.op.restoreBlock': 'Redid restore',
  'redo.op.moveBlock': 'Redid move',
  'redo.op.setProperty': 'Redid property change',
  'redo.op.deleteProperty': 'Redid property change',
  'redo.op.setDate': 'Redid date change',
  'redo.op.setState': 'Redid task state change',
  'redo.op.setPriority': 'Redid priority change',
  'redo.op.addTag': 'Redid tag',
  'redo.op.removeTag': 'Redid tag',
  'redo.op.addAttachment': 'Redid attachment',
  'redo.op.deleteAttachment': 'Redid attachment',
  'redo.op.renameAttachment': 'Redid attachment rename',
  'redo.op.addPageAlias': 'Redid alias',
  'redo.op.removePageAlias': 'Redid alias',
  'redo.op.resizeCard': 'Redid resize',
  'redo.op.styleCard': 'Redid card style',
  'redo.op.connectCards': 'Redid connector',
  'redo.op.styleConnector': 'Redid connector style',
  'redo.op.labelConnector': 'Redid connector label',
  'redo.op.deleteConnector': 'Redid connector delete',
  'redo.op.newCard': 'Redid new card',

  // Translators: History view load-error banner, with a Retry button, and a toast.
  'history.loadFailed': "Couldn't load the history. Try again, or restart Agaric.",

  // Translators: Toast when reverting the ticked History entries fails.
  'history.revertFailed': 'Failed to revert operations',
  // Translators: Toasts after pressing Undo on the "Reverted successfully" toast of the Block
  // History sheet: the restore could not be undone, or was undone.
  'history.restoreUndoFailed': 'Could not undo the restore',
  'history.restoreUndone': 'Restore undone',

  // Translators: Button on each History view entry that undoes every change made after it:
  // screen-reader label, tooltip, and the short text shown
  // beside its icon on touch screens.
  'history.restoreToHereLabel': 'Go back to here',
  'history.restoreToHereTooltip': 'Undoes every change made after this one.',
  'history.restoreToHereTouchLabel': 'Go back',

  // Translators: Confirmation dialog of "Go back to here": title and body; {{timestamp}} = the
  // entry's date and time, e.g. "Jun 17, 2026, 2:05 PM"; {{page}} = the page whose history is shown.
  // "That" = this point in time; "this" = going back.
  'history.restoreToTitle': 'Go back to {{timestamp}}?',
  'history.restoreAllToDescription':
    'Every change made after that is undone, on every page of all your spaces, except things deleted for good. To undo a single change, select it and revert it instead. You can undo this too.',
  'history.restorePageToDescription':
    'Every change made after that on the page “{{page}}” is undone, except things deleted for good. To undo a single change, select it and revert it instead. You can undo this too.',

  // Translators: Toasts after "Go back to here": {{count}} = changes reverted, or changes that
  // cannot be reverted and were skipped; then the failure message.
  'history.restoreSuccess_one': '{{count}} operation reverted successfully',
  'history.restoreSuccess_other': '{{count}} operations reverted successfully',
  'history.restoreSkipped_one': '{{count}} non-reversible operation was skipped',
  'history.restoreSkipped_other': '{{count}} non-reversible operations were skipped',
  'history.restoreFailed': 'Failed to restore — please try again',

  // Translators: Confirm button of the "Go back to …?" dialog (verb).
  'history.restoreButton': 'Go back',

  // Translators: Confirmation dialog for reverting the ticked History entries: title, body and
  // confirm button (verb); {{count}} = ticked changes.
  'history.revertTitle_one': 'Revert {{count}} change?',
  'history.revertTitle_other': 'Revert {{count}} changes?',
  'history.revertDescription': 'You can revert this too.',
  'history.revertButton': 'Revert',

  // Translators: Toasts after "Restore this version" in the Block History sheet: success, failure,
  // and an entry whose text cannot be restored.
  'history.revertedSuccessfully': 'Reverted successfully',
  'history.revertPanelFailed': 'Failed to revert',
  'history.notRestorable': "This entry can't be restored",

  // Translators: Marks on a history entry. foreignOp: text of the ⓘ button beside the icon on a
  // change synced from another device; foreignOpInfoLabel:
  // that button's screen-reader label. agentOp: screen-reader text of the chip on a change written
  // by an AI agent (an assistant app given Agent access); {{name}} = the agent's name.
  'history.foreignOp': 'Made on another device. Undo it there.',
  'history.foreignOpInfoLabel': 'Made on another device',
  'history.agentOp': 'Written by agent {{name}}',

  // Translators: Error when the text comparison of an entry fails to load (a toast, or inline in
  // the Block History sheet).
  'history.loadDiffFailed': 'Failed to load diff',

  // Translators: Block History sheet, expanded entry: a two-option switch choosing what the
  // comparison shows ("Just this change" = this edit alone; "Compared to current" = this version
  // against the block's current text) and its screen-reader label; the button that puts the block
  // back to this version ({{timestamp}} = how long ago, e.g. "5 minutes ago"); and the
  // screen-reader name of the preview of that version's text.
  // Part B — segmented control + primary button in the per-block
  // history panel's expanded preview state.
  'history.diffMode.justThisChange': 'Just this change',
  'history.diffMode.comparedToCurrent': 'Compared to current',
  'history.diffMode.label': 'Diff mode',
  'history.restoreThisVersion': 'Restore this version ({{timestamp}})',
  'history.previewLabel': 'Preview of historical content',

  // Translators: Screen-reader label of the change-type dropdown of the history filter bar.
  'history.filterByTypeLabel': 'Filter by operation type',
  // Translators: Screen-reader name of the list of history entries.
  'history.entriesLabel': 'History entries',
  // Translators: Short visible label beside a lock icon on an entry that cannot be undone.
  'history.nonReversibleLabel': 'Non-reversible action',
  // Translators: The ✕ button beside the change-type dropdown: screen-reader label (this one) and
  // tooltip (filterBar.clear).
  'history.clearFilter': 'Clear filter',
  'history.filterBar.clear': 'Clear active filter',

  // Translators: Floating toolbar shown on touch screens only in the History view: its
  // screen-reader label, then the buttons (label and tooltip) that move the highlight to the
  // previous or next entry.
  'history.touchNavLabel': 'List navigation',
  'history.touchNavPrev': 'Previous entry',
  'history.touchNavNext': 'Next entry',

  // Translators: Screen-reader label of the ✕ button that empties the Trash filter box.
  'trash.searchClear': 'Clear filter',

  // Translators: Hint in the Trash selection toolbar; "Shift+click" = hold the Shift key and click.
  'trash.batchHint': 'Tip: Shift+click to select a range',

  // Translators: Toasts after a Trash row's Restore or "Delete for good" button. restoredTo:
  // {{page}} = the title of the page the block is back on; restoredNamed: {{name}} = the title of a
  // restored page or tag; openRestored = the button that opens the page. loadFailed is also shown in place of the list when it cannot load.
  'trash.blockRestored': 'Block restored',
  'trash.restoredTo': 'Restored to {{page}}',
  'trash.restoredNamed': 'Restored “{{name}}”',
  'trash.openRestored': 'Open',
  'trash.restoreFailed': 'Failed to restore block',
  'trash.blockPurged': 'Block permanently deleted',
  'trash.purgeFailed': "Couldn't delete the item",
  'trash.loadFailed': 'Failed to load trash',

  // Translators: Screen-reader announcement after "Load more" in a history list; {{count}} =
  // entries just added.
  'history.loadedMoreEntries_one': 'Loaded {{count}} more entry',
  'history.loadedMoreEntries_other': 'Loaded {{count}} more entries',

  // Translators: Header of a collapsible card at the top of the History view (whole-space history):
  // it deletes old change records for good to save space.
  'compaction.title': 'Remove old history',

  // Translators: Labels of that card's rows; the number or date stands beside each.
  'compaction.totalOps': 'Changes recorded',
  'compaction.oldestOp': 'Oldest change',
  'compaction.eligibleOps': 'Old enough to remove',

  // Translators: Button on that card; it opens the dialog below.
  'compaction.compactNow': 'Remove…',

  // Translators: Confirmation dialog of that button: title, body and confirm button.
  // {{count}} = changes to delete, {{days}} = the age limit in days.
  'compaction.confirmTitle': 'Remove history older than {{days}} days?',
  'compaction.confirmDescription_one':
    '{{count}} change can no longer be viewed or undone. Your notes stay as they are.',
  'compaction.confirmDescription_other':
    '{{count}} changes can no longer be viewed or undone. Your notes stay as they are.',
  'compaction.compactButton': 'Remove',

  // Translators: Toasts of that card: {{count}} = change records deleted; removing them failed;
  // its status could not be loaded.
  'compaction.success_one': 'Removed {{count}} old change',
  'compaction.success_other': 'Removed {{count}} old changes',
  'compaction.failed': "Couldn't remove old history",
  'compaction.loadFailed': "Couldn't check the old history",

  // Translators: Label before the time of deletion on a Trash row, e.g. "Deleted: 3 days ago".
  'trash.deletedPrefix': 'Deleted:',

  // Translators: Body of the confirmation for putting a block's text back to an older version;
  // {{timestamp}} = the version's date and time.
  'history.restoreConfirmDescription':
    'This will replace the current block content with the version from {{timestamp}}. You can undo this change.',

  // Translators: Shown in place of the text comparison when the two versions are identical.
  'history.diff.empty': 'No changes',

  // Translators: Shown in place of the History view's "Remove old history" card when it fails.
  'compactionCard.errorBoundary': "Couldn't check the old history.",
}
