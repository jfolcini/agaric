/**
 * Keys every locale must keep in English, because a parser or the platform
 * reads their values. `locale-catalogs.test.ts` fails a translation of one,
 * and the pseudo-locale (`src/lib/i18n/en-XA/index.ts`) leaves them as they are.
 */
export const ENGLISH_IN_EVERY_LOCALE: readonly string[] = [
  // Example input for `parse-date.ts`, which reads English words only.
  'dateChip.placeholder',
  // Literal examples, notation, and names.
  'filters.example.priority',
  'linkEdit.urlPlaceholder',
  'advancedQuery.aggregate.contributingCount',
  'agentAccess.agents.namePlaceholder',
  'data.importEnexLabel',
  'data.importJexLabel',
  'referenceSheet.markdown.title',
  'settings.themeDracula',
  'settings.themeOneDarkPro',
  'settings.noteFontInter',
  'settings.noteFontLiterata',
  'settings.noteFontHyperlegible',
  'settings.codeFontJetBrainsMono',
  'integrations.github.title',
  'integrations.gitlab.title',
  // A longer word leaves the row's state no room (`e2e/nothing-cut-off.spec.ts`).
  'sidebar.sync',
]
