/**
 * i18n namespace: page-source
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const pageSource: Record<string, string> = {
  // Source mode: the page edited as one markdown buffer.
  // Translators: "Edit as Markdown" mode, where the whole page is edited as one plain-text Markdown
  // buffer: the PageHeader kebab menu item and page-mode footer link that open it, the text area's
  // aria-label, the tooltip of the grip button in its toolbar, and the help text under the editor
  // (Enter, Shift+Enter and Escape are key names).
  'pageSource.edit': 'Edit as Markdown',
  'pageSource.editorLabel': 'Markdown source',
  'pageSource.blockMenuTip': 'Actions for the block at the cursor',
  'pageSource.hintTouch':
    "A blank line separates blocks; list items need none. New line on the toolbar breaks a line within a block. Deleting a block's lines deletes it, and joining two blocks deletes the second.",
  'pageSource.hint':
    "A blank line separates blocks; list items need none. Enter starts a new block and Shift+Enter a new line in the same one. Each block keeps its id while you edit it, and a block you cut and paste moves. Deleting a block's lines deletes it, and joining two blocks deletes the second. Escape leaves the editor, asking first when you changed it.",

  // Translators: Edit as Markdown: note above the editor when unsaved edits were brought back. The
  // "Points to" strings are read by screen readers for a block-reference token at the cursor;
  // {{title}} = the referenced page or block's text. The last pair is a warning toast after saving:
  // {{count}} = number of references, {{tokens}} = a comma-separated list of the raw tokens.
  'pageSource.draftRestored': 'Restored your unsaved edits.',
  'pageSource.ulidHint': 'Points to {{title}}',
  'pageSource.ulidHintDeleted': 'Points to {{title}}, deleted or missing',
  'pageSource.unresolvedTokens_one': '{{count}} reference points to nothing: {{tokens}}',
  'pageSource.unresolvedTokens_other': '{{count}} references point to nothing: {{tokens}}',

  // Translators: Edit as Markdown: notice above a read-only box holding unsaved edits from an older
  // app version, its "Copy earlier edits" button, and the toasts after copying.
  'pageSource.legacyDraft':
    "Unsaved edits from an earlier version of Edit as Markdown cannot be opened here. Copy what you need from them: saving, discarding or editing this page's Markdown replaces them.",
  'pageSource.copyLegacyDraft': 'Copy earlier edits',
  'pageSource.legacyDraftCopied': 'Earlier edits copied',
  'pageSource.copyFailed': 'Failed to copy the earlier edits',

  // Translators: Edit as Markdown: error messages if the page text cannot be loaded or saved, and
  // the toast title after a successful save.
  'pageSource.loadFailed': 'Failed to load the markdown source',
  'pageSource.saveFailed': 'Failed to save the markdown source',
  'pageSource.saved': 'Markdown saved',

  // Translators: Edit as Markdown: details under the save toast. The counts are joined into one
  // line, e.g. "2 blocks deleted, 3 created, 1 edited, 1 moved" (created / edited / moved refer to
  // blocks). "Created:" is followed by a list of new page and tag names,
  // "Saved differently than written:" by a list of warnings (keep both colons). undoStale is a
  // toast when Undo is pressed after the page changed again.
  'pageSource.countDeleted_one': '{{count}} block deleted',
  'pageSource.countDeleted_other': '{{count}} blocks deleted',
  'pageSource.countCreated_one': '{{count}} created',
  'pageSource.countCreated_other': '{{count}} created',
  'pageSource.countEdited_one': '{{count}} edited',
  'pageSource.countEdited_other': '{{count}} edited',
  'pageSource.countMoved_one': '{{count}} moved',
  'pageSource.countMoved_other': '{{count}} moved',
  'pageSource.reportCreated': 'Created:',
  'pageSource.reportWarnings': 'Saved differently than written:',
  'pageSource.undoStale': 'The page changed after the save, so it can no longer be undone here',

  // Translators: Edit as Markdown: confirmation dialogs (ConfirmDialog). The first asks before
  // leaving with unsaved changes ("Discard" confirms; the cancel button is "Keep editing"); the
  // second asks before saving an empty text, which deletes the whole page content.
  'pageSource.discardTitle': 'Discard your changes?',
  'pageSource.discardBody':
    'Your changes to the Markdown are not saved. Discarding them leaves the page as it is.',
  'pageSource.discard': 'Discard',
  'pageSource.deleteAllTitle': 'Delete every block on this page?',
  'pageSource.deleteAllBody':
    "The source is empty, so saving it deletes every block on this page and the page's properties, aliases and tags.",
  'pageSource.deleteAll': 'Delete all',

  // Translators: Edit as Markdown: dialog shown on save when the page was changed elsewhere
  // (another device or window); the description is followed by a list of the changed lines.
  // "Added:", "Removed:" and "Changed:" are screen-reader prefixes before each listed line, also in
  // the Changes tab (keep the colon).
  'pageSource.conflictTitle': 'This page changed',
  'pageSource.conflictDescription': 'Since you opened the source, this changed elsewhere:',
  'pageSource.onlyOrderChanged': 'Only the order of blocks changed.',
  'pageSource.changeAdded': 'Added:',
  'pageSource.changeRemoved': 'Removed:',
  'pageSource.changeChanged': 'Changed:',

  // Translators: Edit as Markdown: "Show" is the screen-reader name (aria-label) of the tab strip
  // with the Edit / Preview / Changes tabs; "Edit" is the first tab (a verb; the text editor
  // itself).
  'pageSource.view': 'Show',
  'pageSource.modeEdit': 'Edit',

  // Translators: Page mode switch in the PageHeader and on a journal day: "Editing mode" is its
  // aria-label; Blocks / Page are its two short options, edit block by block or the whole page as
  // one document. "Page" is also a link in the Edit as Markdown editor that switches to page mode.
  // The hint is the tooltip of "Page", followed by a keyboard shortcut in parentheses.
  // "Edit as page" / "Edit as blocks" is the same switch as a "Page actions" menu item on phones;
  // "Page text" is the aria-label of the page-mode editor.
  'pageMode.switchLabel': 'Editing mode',
  'pageMode.blocks': 'Blocks',
  'pageMode.page': 'Page',
  'pageMode.pageHint': 'Edit the whole page as one document',
  'pageMode.editAsPage': 'Edit as page',
  'pageMode.editAsBlocks': 'Edit as blocks',
  'pageMode.editorLabel': 'Page text',

  // Translators: Page mode: tooltip of the task button in the toolbar (TODO is the task marker); two
  // error toasts for a save that failed; the placeholder of an empty page ([[, @ and (( are
  // characters the user types, keep them); and the two links in the footer under the page, read as
  // "Supports Markdown. Type / for commands", each opening a reference side sheet.
  'pageMode.todoToggleTip': 'Set or clear TODO',
  'pageMode.saveFailed':
    'Some changes to this page could not be saved yet. Your text is kept, and is saved again with your next edit.',
  'pageMode.saveFailedCopyNow':
    'Some changes to this page could not be saved, and no safe copy of your text could be kept. Copy it now.',
  'pageMode.placeholder':
    'Type [[ to link, @ to tag, (( to reference a block · Shift+Enter for a line break',
  'pageMode.footerHint.markdown': 'Supports Markdown',
  'pageMode.footerHint.commands': 'Type / for commands',

  // Translators: Reference side sheets opened from the page-mode footer: one lists Markdown syntax,
  // the other slash commands. Each has a title, a description and a filter box (placeholder and
  // aria-label). {{filter}} = the text typed in the filter box.
  'referenceSheet.markdown.title': 'Markdown',
  'referenceSheet.markdown.description': 'What you can type, and what it becomes.',
  'referenceSheet.markdown.filter': 'Filter Markdown',
  'referenceSheet.commands.title': 'Slash commands',
  'referenceSheet.commands.description': 'Type / in the text, then a command’s name.',
  'referenceSheet.commands.filter': 'Filter commands',
  'referenceSheet.noMatches': 'Nothing matches “{{filter}}”',

  // Translators: Page mode info toasts. keptAsNew: blocks the user was editing were deleted on
  // another device or window. switchedToBlocks: {{reason}} = a full sentence saying why, e.g.
  // pageMode.blocked.overCap.
  'pageMode.keptAsNew_one':
    'A block you were editing was deleted elsewhere. Your text is kept as a new block.',
  'pageMode.keptAsNew_other':
    '{{count}} blocks you were editing were deleted elsewhere. Your text is kept as new blocks.',
  'pageMode.switchedToBlocks': '{{reason}} This page is back in block mode.',

  // Translators: Page mode floating toolbars over a link or a code block: their
  // screen-reader names (aria-label), the code block's "Copy code" button (tooltip and aria-label)
  // and its toasts.
  'pageMode.linkActions': 'Link actions',
  'pageMode.codeActions': 'Code block actions',
  'pageMode.codeCopy': 'Copy code',
  'pageMode.codeCopied': 'Code copied to clipboard',
  'pageMode.codeCopyFailed': "Couldn't copy the code",

  // Translators: Why page mode cannot open this page: inserted as {{reason}} into
  // pageMode.switchedToBlocks, also shown alone in a toast and as the disabled reason of the Page
  // switch. {{cap}} = the block limit; {{blocks}} = this page's number of blocks. blockedInfo =
  // screen-reader label of the (i) button beside the Page switch that shows that reason.
  'pageMode.blocked.overCap':
    'Page mode opens pages of up to {{cap}} blocks; this one has {{blocks}}.',
  'pageMode.blockedInfo': 'Why page mode is unavailable',

  // Translators: Edit as Markdown: the Preview and Changes tabs (nouns; "Changes" also names the
  // line diff), the Save button with the number of changes ({{count}}), the empty Changes and
  // Preview tabs, and a collapsed row of unchanged lines in the diff ({{count}} = lines).
  'pageSource.preview': 'Preview',
  'pageSource.changes': 'Changes',
  'pageSource.saveChanges_one': 'Save ({{count}} change)',
  'pageSource.saveChanges_other': 'Save ({{count}} changes)',
  'pageSource.noChanges': 'No changes to the Markdown yet.',
  'pageSource.previewEmpty': 'Saved like this, the page has no blocks.',
  'pageSource.unchangedLines_one': '{{count}} unchanged line',
  'pageSource.unchangedLines_other': '{{count}} unchanged lines',

  // Translators: Edit as Markdown buttons: "Keep editing" closes the discard or conflict dialog and
  // returns to the editor. In the conflict dialog, Merge and Overwrite each have an explanation
  // shown under the dialog; the third button is "Reload".
  'pageSource.keepEditing': 'Keep editing',
  'pageSource.merge': 'Merge',
  'pageSource.mergeHint':
    'Merge saves your text with the changes made elsewhere folded in. Where both sides changed a block differently, both versions are kept.',
  'pageSource.overwrite': 'Overwrite',
  'pageSource.overwriteWarning':
    'Overwrite keeps your text over everything changed elsewhere since you opened it: edits made there are reverted, blocks added there are deleted, blocks deleted there come back as new copies, and a page renamed there is linked by its old name, which creates a new page.',
}
