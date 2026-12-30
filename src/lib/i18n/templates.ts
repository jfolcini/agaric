/**
 * i18n namespace: templates
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const templates: Record<string, string> = {
  // Translators: Templates view (opened from the Sidebar): intro text at the top
  // ("/template" is a slash command the user types, keep it as is; "placeholders below" = the list
  // at the bottom), the empty state, the search box (placeholder and aria-label), and the
  // "Journal template" badge on a template that is applied to new journal days.
  'templates.description':
    'A template is a page you can start a new page from, or copy into any other page with /template. The placeholders below fill in when it is used.',
  'templates.empty': 'No templates yet. Mark a page as a template to see it here.',
  'templates.search': 'Search templates…',
  'templates.journalIndicator': 'Journal template',

  // Scope badge: every template now carries a scope indicator beside
  // its title so a journal template is distinguishable from a regular page
  // template before opening it. Journal templates keep `journalIndicator`;
  // all other templates show `pageIndicator`.
  // Translators: Templates view list: badge on a regular page template and the explanation behind
  // the ⓘ beside it, with that ⓘ's screen-reader label; screen-reader labels of a row's open and
  // remove buttons ("template status" = being marked as a template); the empty state when the
  // search matches nothing; the create form at the top (button, placeholder, label) and its error
  // toasts. {{name}} = a template's page title; {{total}} = number of templates.
  'templates.pageIndicator': 'Page template',
  'templates.pageTooltip':
    "A page template — inserting it adds this content's blocks to the current page.",
  'templates.scopeInfoLabel': 'About the template type of {{name}}',
  'templates.openView': 'Open Templates',
  'templates.navigateLabel': 'Open template {{name}}',
  'templates.removeTemplateLabel': 'Stop using {{name}} as a template',
  'templates.noSearchResults': 'No templates match your search.',
  'templates.noSearchResultsWithTotal':
    'No templates match your search ({{total}} templates total).',
  'templates.create': 'Create template',
  'templates.newTemplatePlaceholder': 'New template name...',
  'templates.newTemplateInputLabel': 'New template name',
  'templates.createFailed': 'Failed to create template',
  'templates.titleTaken': 'A page titled "{{name}}" already exists in this space',

  // Dynamic-variable discoverability. These tokens are expanded by `expandTemplateVariables`
  // when a template is inserted.
  // Translators: Templates view, bottom row: "Placeholders:" labels a list of tokens like
  // "<% today %>" (keep the colon). The ⓘ beside it ("About placeholders" is its screen-reader
  // label) opens the intro and one "variable" string per token, saying what it is replaced with
  // when the template is inserted. Keep literal syntax as is: YYYY-MM-DD, HH:MM,
  // "time:/datetime:", "date+7, date-1".
  'templates.variablesHintLabel': 'Placeholders:',
  'templates.variablesHintIntro':
    'Type these anywhere in a template; each fills in when the template is inserted.',
  'templates.variablesHintInfoLabel': 'About placeholders',
  'templates.variableToday': 'Current date (YYYY-MM-DD)',
  'templates.variableTime': 'Current time (HH:MM)',
  'templates.variableDatetime': 'Current date and time',
  'templates.variablePageTitle': 'Title of the page you insert into',
  // Configurable formats, date math, and extra built-ins.
  'templates.variableTodayFormat': 'Date with a custom format (also time:/datetime:)',
  'templates.variableDateMath': 'Today ± N days (e.g. date+7, date-1)',
  'templates.variableWeekday': 'Current day name (e.g. Monday)',
  'templates.variableMonth': 'Current month name (e.g. June)',
  'templates.variableIsoweek': 'ISO week number',
  'templates.variableCursor': 'Where the caret starts, on the day or page the template makes',
  'templates.variableRecording':
    'On a block of its own, where a new meeting puts its recording; other inserts leave it out',
  // Translators: After the first placeholders shown in the Templates view, how many more the ⓘ
  // beside them lists. {{n}} = that count, always several.
  'templates.variablesMore': '+{{n}} more',

  // Translators: Templates view: toasts after removing a page's template status (the page stays, it
  // is no longer a template). {{name}} = the page title.
  'templates.removeTemplateFailed': 'Failed to remove template status',
  'templates.templateRemoved': 'Removed template status from {{name}}',

  // Translators: Templates view: explanation behind the ⓘ beside the "Journal template" badge.
  'templates.journalTooltip':
    'This template is automatically applied when creating new journal entries',

  // Translators: Templates view: confirmation dialog (ConfirmDialog) before removing a page's
  // template status. {{name}} = the page title.
  'templates.removeConfirmTitle': 'Stop using “{{name}}” as a template?',
  'templates.removeConfirmDesc': 'The page stays.',
  'templates.removeConfirmDescJournal': 'The page stays. New days start empty.',
  'templates.removeConfirmAction': 'Stop using',
}
