/**
 * i18n namespace: page-header
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const pageHeader: Record<string, string> = {
  // Translators: PageHeader (title bar of an open page): screen-reader name (aria-label) of the
  // editable page title.
  'pageHeader.pageTitle': 'Page title',

  // Translators: PageHeader kebab menu (the "Page actions" menu): items that undo or redo the
  // latest change to this page.
  'pageHeader.undoAction': 'Undo last page action',
  'pageHeader.redoAction': 'Redo last page action',

  // Translators: Toasts after the page title is edited in the PageHeader. "this space" = the
  // current space, a separate collection of pages.
  'pageHeader.pageRenamed': 'Page renamed',
  'pageHeader.renameFailed': 'Failed to rename page',
  'pageHeader.renameDuplicateTitle': 'A page with this title already exists in this space',

  // Translators: The question after a page or tag is renamed while others stand under the old name
  // ("Health/Meal plan" under "Health"; "it" is the renamed one), its two buttons, and what is said
  // after it. `line` shows an old and a new name; `keeps` and `keepsSpaced` one that is left out; `more` closes a list
  // that was cut short. `doneWithout` adds to a "Done" text ({{done}}) how many names were left as they
  // are, because another device or window changed them first.
  'nestedRename.pagesTitle_one': 'Rename the page under it too?',
  'nestedRename.pagesTitle_other': 'Rename the {{count}} pages under it too?',
  'nestedRename.tagsTitle_one': 'Rename the tag under it too?',
  'nestedRename.tagsTitle_other': 'Rename the {{count}} tags under it too?',
  'nestedRename.pagesConfirm_one': 'Rename {{count}} page',
  'nestedRename.pagesConfirm_other': 'Rename {{count}} pages',
  'nestedRename.tagsConfirm_one': 'Rename {{count}} tag',
  'nestedRename.tagsConfirm_other': 'Rename {{count}} tags',
  'nestedRename.pagesKeep': 'Only this page',
  'nestedRename.tagsKeep': 'Only this tag',
  'nestedRename.line': '{{from}} → {{to}}',
  'nestedRename.more_one': 'and {{count}} more',
  'nestedRename.more_other': 'and {{count}} more',
  'nestedRename.keeps': '{{from}} keeps its name: {{to}} exists already',
  'nestedRename.keepsSpaced': "{{from}} keeps its name: a new tag name can't contain spaces",
  'nestedRename.pagesDone_one': '{{count}} page renamed',
  'nestedRename.pagesDone_other': '{{count}} pages renamed',
  'nestedRename.tagsDone_one': '{{count}} tag renamed',
  'nestedRename.tagsDone_other': '{{count}} tags renamed',
  'nestedRename.doneWithout': '{{done}}. Not renamed: {{left}}, changed in the meantime',
  'nestedRename.pagesTaken': 'The pages under it keep their names: one of the new titles is taken',
  'nestedRename.tagsTaken': 'The tags under it keep their names: one of the new names is taken',
  'nestedRename.tagsSpaced':
    "The tags under it keep their names: a new tag name can't contain spaces",
  'nestedRename.pagesFailed': 'The pages under it could not be renamed',
  'nestedRename.tagsFailed': 'The tags under it could not be renamed',

  // Translators: PageHeader alias row under the title (aliases = other names the page can be linked
  // by): "Also known as:" labels the alias chips (keep the colon); the three "Failed" /
  // "already used" strings are error toasts; "Trash" is the app's Trash view. The input has a
  // placeholder and an aria-label. Add / Done / Edit are small buttons: add the typed alias, stop
  // editing, start editing aliases ("Done" is not a task state). {{alias}} = an alias, in the
  // aria-label of a chip's remove (x) button. "own title" and "already" stand under the input.
  'pageHeader.aliases': 'Also known as:',
  'pageHeader.aliasUpdateFailed': 'Failed to update aliases',
  'pageHeader.aliasTaken':
    'That alias is already used by another page, which may be in another space or in the Trash',
  'pageHeader.aliasIsTitle': "That is the page's own title",
  'pageHeader.aliasRepeated': 'The page has that alias already',
  'pageHeader.loadAliasesFailed': 'Failed to load aliases',
  'pageHeader.newAliasPlaceholder': 'New alias...',
  'pageHeader.newAliasInput': 'New alias input',
  'pageHeader.addAlias': '+ Add alias',
  'pageHeader.add': 'Add',
  'pageHeader.done': 'Done',
  'pageHeader.edit': 'Edit',
  'pageHeader.removeAlias': 'Remove alias {{alias}}',

  // Translators: the page title's right-click menu.
  'pageHeader.cut': 'Cut',
  'pageHeader.copy': 'Copy',
  'pageHeader.paste': 'Paste',
  // Translators: aria-label of the emoji button in the page's tag picker.
  'pageHeader.insertEmoji': 'Insert emoji',

  // Translators: PageHeader tag row: the noun beside the "+" of a page without a tag, the aria-label
  // of that button, which opens the tag picker, and of a tag chip's remove (x) button; {{name}} = a
  // tag name.
  'pageHeader.tag': 'Tag',
  'pageHeader.addTag': 'Add tag',
  'pageHeader.removeTag': 'Remove tag {{name}}',
  // Inherited (derived) tag chips. The screen-reader text marks the
  // chip as derived (styling alone is not color-only); the explanation points
  // at the search filter that matches it, `under:`.
  // Translators: Inherited tag chip (a tag set on a parent block): its screen-reader text, the
  // explanation shown from an (i) button beside it, and that button's screen-reader label.
  // under:#tag is search syntax: keep it as it is.
  'pageHeader.inheritedTag': 'Inherited tag {{name}}',
  'pageHeader.inheritedTagHint':
    'Inherited from a parent block. A search matches it only with under:#tag.',
  'pageHeader.inheritedTagInfo': 'About inherited tags',
  // Translators: Tag picker popover: search input placeholder and aria-label, the popover's
  // aria-label, a button that creates a new tag ({{name}} = the typed tag name), and its empty
  // state.
  'pageHeader.searchTags': 'Search or create tag...',
  'pageHeader.searchTagsLabel': 'Search tags',
  'pageHeader.tagPicker': 'Tag picker',
  'pageHeader.createTag': 'Create "{{name}}"',
  'pageHeader.noMoreTags': 'No more tags',

  // Translators: PageHeader kebab menu: "Page actions" is the menu button's tooltip and aria-label
  // and the menu title. Template items toggle: make this page a template (copied into other pages)
  // or not; make it the journal template (copied into each new journal day) or not. "Canvas" is a
  // checkable item that turns the page into a canvas (a board of cards) or back. The three "Add"
  // items add an alias, a tag or a property to this page.
  'pageHeader.pageActions': 'Page actions',
  'pageHeader.saveAsTemplate': 'Use as template',
  'pageHeader.removeTemplate': 'Stop using as template',
  'pageHeader.setJournalTemplate': 'Set as journal template',
  'pageHeader.removeJournalTemplate': 'Remove journal template',
  'pageHeader.canvas': 'Canvas',
  'pageHeader.menuAddAlias': 'Add alias',
  'pageHeader.menuAddTag': 'Add tag',
  'pageHeader.menuProperties': 'Properties…',

  // Translators: a page's icon, one emoji before its name: the PageHeader kebab menu's items, the
  // screen-reader name of the icon before the title (a button that opens the emoji picker), the
  // picker's heading, and the toast when storing it fails.
  'pageHeader.setIcon': 'Set icon…',
  'pageHeader.menuChangeIcon': 'Change icon…',
  'pageHeader.changeIcon': 'Change icon',
  'pageHeader.removeIcon': 'Remove icon',
  'pageHeader.pageIcon': 'Page icon',
  'pageHeader.iconFailed': 'Could not save the icon',

  // Translators: PageHeader kebab menu: screen-reader names of its groups of items: adding things
  // to the page, ways to view it, its template status, and editing it. "Export" is the item that
  // opens the submenu of ways to copy, save or print the page; "Back" leaves that submenu, and the
  // one of "Move to space", on a phone.
  'pageHeader.sectionAdd': 'Add',
  'pageHeader.sectionView': 'View',
  'pageHeader.sectionTemplate': 'Template',
  'pageHeader.sectionEdit': 'Edit',
  'pageHeader.exportMenu': 'Export',
  'pageHeader.exportBack': 'Back',

  // Translators: PageHeader kebab menu: "Copy as Markdown" copies the page as Markdown text to
  // the clipboard; "Move to Trash" is a menu item and the tooltip of the trash button next to the page
  // title or on a journal day; the title is its confirmation's, {{name}} = the page title.
  'pageHeader.exportMarkdown': 'Copy as Markdown',
  'pageHeader.deletePage': 'Move to Trash',
  'pageHeader.deletePageTitle': 'Move “{{name}}” to the Trash?',

  // Translators: Toasts after the template menu items of the PageHeader kebab menu, and after
  // "Copy as Markdown". The first two are about the page: it is a template now, or is none any more.
  // "template status" = being marked as a template.
  'pageHeader.templateSaved': 'Now a template',
  'pageHeader.templateRemoved': 'No longer a template',
  'pageHeader.templateFailed': 'Failed to update template status',
  'pageHeader.journalTemplateSaved': 'Set as journal template',
  'pageHeader.journalTemplateRemoved': 'Journal template removed',
  'pageHeader.journalTemplateFailed': 'Failed to update journal template',
  'pageHeader.exportCopied': 'Markdown copied to clipboard',
  'pageHeader.exportFailed': 'Export failed',

  // Translators: PageHeader kebab menu items and their toasts: save the page as a .md file;
  // "Print…" opens the system print dialog; "Copy app link" copies a link that opens this page in
  // Agaric. {{fileName}} = a file name like "Meeting notes.md"; "Downloads" is the system Downloads
  // folder.
  'pageHeader.saveMarkdownFile': 'Save as Markdown file',
  'pageHeader.print': 'Print…',
  'pageHeader.printPreparing': 'Getting the page ready to print…',
  'pageHeader.printFailed': 'Could not open the print dialog',
  'pageHeader.markdownFileSaved': 'Saved {{fileName}} to Downloads',
  'pageHeader.markdownFileSaveFailed': 'Could not save the Markdown file',
  // Translators: On Android, a menu item that gives the text of the page or block to another app,
  // and why it could not.
  'pageHeader.share': 'Share…',
  'pageHeader.shareTooLong':
    'This is too long to share as text. Save it as a Markdown file instead.',
  'pageHeader.shareFailed': 'Could not share the text',
  'pageHeader.copyAppLink': 'Copy app link',
  'pageHeader.appLinkCopied': 'App link copied to clipboard',
  'pageHeader.appLinkCopyFailed': 'Could not copy the app link',

  // Translators: Page deletion: a toast, the body of the delete confirmation dialog (PageHeader
  // and Pages view), and the tooltip and aria-label of the bookmark button next to the page title
  // or on a journal day. "trash" = the Trash view.
  'pageHeader.deleteFailed': 'Failed to delete page',
  'pageHeader.addBookmark': 'Bookmark this page',
  'pageHeader.removeBookmark': 'Remove this page from bookmarks',

  // Part A — shared toast/restore copy for the page-delete flow
  // surfaced by both `PageHeader` and journal `DaySection` via
  // `usePageDeleteAction`. Kept in its own `pageDeleteAction.*` namespace
  // so journal callers don't have to import `pageHeader.*` keys.
  // Translators: Toast after a page was moved to the Trash; {{text}} is its title. An Undo button
  // is inside the toast.
  'pageDeleteAction.trashed': 'Moved “{{text}}” to Trash',

  // Translators: Toast when a page could not be deleted (from the PageHeader, a journal day or the
  // Pages view). "Retry" is a button inside the toast.
  'pageDeleteAction.deleteFailed': 'Could not move the page to Trash',
  'pageDeleteAction.retry': 'Retry',

  // Translators: PageHeader: screen-reader name of the breadcrumb (the path above the title of a
  // page named like "Projects/Work").
  'pageHeader.breadcrumbLabel': 'Page breadcrumb',

  // Translators: PageHeader kebab menu items: open the outline (list of the page's headings), show
  // the page in the Graph view, open this page's edit history.
  'pageHeader.openOutline': 'Open outline',
  'pageHeader.foldHeadings': 'Collapse all headings',
  'pageHeader.unfoldHeadings': 'Expand all headings',
  'pageHeader.showInGraph': 'Show in graph',
  'pageHeader.pageHistory': 'Page history',

  // Translators: Outline side sheet listing the page's headings: title, empty state and
  // screen-reader name. pages.tags.empty is the empty state of the tag picker when every tag is
  // already added.
  'outline.title': 'Outline',
  'outline.empty': 'No headings found',
  'outline.navLabel': 'Page outline',
  'pages.tags.empty': 'No more tags',
  'pages.outline.empty': 'No headings found',
  'pages.outline.emptyHint': 'Type # and a space at the start of a line to make one.',
}
