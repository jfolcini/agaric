/**
 * i18n namespace: pages
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const pages: Record<string, string> = {
  // Translators: Pages view tree of namespaced pages (titles with "/", e.g. "Projects/Work"):
  // aria-label of the "+" button on a folder and a row of a page's menu; each creates a page under it.
  // {{path}} = a full page path like "Projects/Work".
  'pageTree.createUnder': 'Create page under {{path}}',

  // Translators: Empty state when the current space has no page open: message, description, and a
  // button that opens the Journal view.
  'pageEditor.empty.message': 'No page open',
  'pageEditor.empty.description':
    "This space doesn't have a page open yet. Head to the Journal to start writing, or browse your pages.",
  'pageEditor.empty.goToJournal': 'Go to Journal',

  // Translators: New page dialog: title, the title input's aria-label and placeholder
  // ("Untitled", shown greyed out). "Start from" labels a list, chosen from below the title: "Empty
  // page", then the user's templates by name. {{path}} = the parent namespace the page is created
  // in, like "Projects/Work".
  'newPageDialog.title': 'New page',
  'newPageDialog.inputLabel': 'New page title',
  'newPageDialog.placeholder': 'Untitled',
  'newPageDialog.startFrom': 'Start from',
  'newPageDialog.emptyPage': 'Empty page',
  'newPageDialog.parentPath': 'Inside {{path}}',

  // Translators: New page dialog: list of pages with a similar name and the messages when the title
  // is already taken. {{title}} = a page title; {{alias}} = another name of that page.
  // "alias: {{alias}}" is small text under a similar page (keep it short). "Open" is a verb (button
  // on each similar page; {{title}} is in its aria-label); "Open it" opens the existing page
  // instead of creating one.
  'newPageDialog.similarHeading': 'Similar pages: open one instead?',
  'newPageDialog.exists': 'A page named \u201C{{title}}\u201D already exists.',
  'newPageDialog.aliasExists': '\u201C{{alias}}\u201D is an alias of \u201C{{title}}\u201D.',
  'newPageDialog.aliasOf': 'alias: {{alias}}',
  'newPageDialog.open': 'Open',
  'newPageDialog.openPage': 'Open {{title}}',
  'newPageDialog.openExisting': 'Open it',
  'newPageDialog.create': 'Create',
  'newPageDialog.cancel': 'Cancel',

  // `from` and `to` are the one page's titles; `count` the pages renamed.
  // Translators: Info toast when the app renamed pages because another page in the same space had
  // the same name (for example after a sync between devices). {{from}} / {{to}} = the old and new
  // title (the new one gets a number, like "Notes (2)"); {{count}} = number of pages renamed.
  // "History" is the History view.
  'pages.nameTieRenamed_one':
    'Renamed “{{from}}” to “{{to}}”: another page in this space already had that name.',
  'pages.nameTieRenamed_other':
    'Renamed {{count}} pages whose names another page in their space already had. History lists each rename.',

  // Translators: screen-reader label of the arrow that shows or hides the pages under a page, in
  // the Pages view and at the bottom of a page. {{path}} = the page's title, like "Projects/Work".
  'pageTree.pagesIn': 'Pages in {{path}}',

  // Bug 2 — child-pages tree section at the bottom of PageEditor.
  // Renders only when the current page actually has descendants (the
  // section hides itself otherwise), so `pagesTree.empty` is reserved
  // for the deliberate "no descendants" copy if a caller chooses to
  // surface it (e.g. a debug view).
  // Translators: Collapsible section at the bottom of a page listing its child pages (pages titled
  // with this page's title and "/"): heading, empty state, screen-reader name. {{title}} = this
  // page's title.
  'pagesTree.title': 'Pages inside',
  'pagesTree.empty': 'No child pages.',
  'pagesTree.ariaLabel': 'Child pages of {{title}}',
}
