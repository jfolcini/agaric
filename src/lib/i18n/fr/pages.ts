/**
 * i18n namespace: pages — French (`fr`).
 *
 * Mirrors `src/lib/i18n/pages.ts` key for key, in the same order.
 */

export const pages: Record<string, string> = {
  'pageTree.createUnder': 'Créer une page sous {{path}}',
  'pageEditor.empty.message': 'Aucune page ouverte',
  'pageEditor.empty.description':
    'Cet espace n’a pas encore de page ouverte. Allez dans le journal pour commencer à écrire, ou parcourez vos pages.',
  'pageEditor.empty.goToJournal': 'Aller au journal',
  'newPageDialog.title': 'Nouvelle page',
  'newPageDialog.inputLabel': 'Titre de la nouvelle page',
  'newPageDialog.placeholder': 'Sans titre',
  'newPageDialog.startFrom': 'Partir de',
  'newPageDialog.emptyPage': 'Page vide',
  'newPageDialog.parentPath': 'Dans {{path}}',
  'newPageDialog.similarHeading': 'Pages similaires\u00A0: en ouvrir une à la place\u00A0?',
  'newPageDialog.exists': 'Une page nommée “{{title}}” existe déjà.',
  'newPageDialog.aliasExists': '“{{alias}}” est un alias de “{{title}}”.',
  'newPageDialog.aliasOf': 'alias\u00A0: {{alias}}',
  'newPageDialog.open': 'Ouvrir',
  'newPageDialog.openPage': 'Ouvrir {{title}}',
  'newPageDialog.openExisting': 'L’ouvrir',
  'newPageDialog.create': 'Créer',
  'newPageDialog.cancel': 'Annuler',
  'pages.nameTieRenamed_one':
    '“{{from}}” renommée en “{{to}}”\u00A0: une autre page de cet espace portait déjà ce nom.',
  'pages.nameTieRenamed_other':
    '{{count}} pages renommées, car une autre page de leur espace portait déjà leur nom. L’historique liste chaque renommage.',
  'pageTree.pagesIn': 'Pages dans {{path}}',
  'pagesTree.title': 'Arborescence des pages',
  'pagesTree.empty': 'Aucune page enfant.',
  'pagesTree.ariaLabel': 'Pages enfants de {{title}}',
}
