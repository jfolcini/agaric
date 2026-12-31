/**
 * i18n namespace: pages — German (`de`).
 *
 * Mirrors `src/lib/i18n/pages.ts` key for key, in the same order.
 */

export const pages: Record<string, string> = {
  'pageTree.createUnder': 'Seite unter {{path}} erstellen',
  'pageEditor.empty.message': 'Keine Seite geöffnet',
  'pageEditor.empty.description':
    'In diesem Bereich ist noch keine Seite geöffnet. Wechsle zum Journal, um zu schreiben, oder sieh dir deine Seiten an.',
  'pageEditor.empty.goToJournal': 'Zum Journal',
  'newPageDialog.title': 'Neue Seite',
  'newPageDialog.inputLabel': 'Titel der neuen Seite',
  'newPageDialog.placeholder': 'Ohne Titel',
  'newPageDialog.startFrom': 'Beginnen mit',
  'newPageDialog.emptyPage': 'Leere Seite',
  'newPageDialog.parentPath': 'In {{path}}',
  'newPageDialog.similarHeading': 'Ähnliche Seiten: lieber eine davon öffnen?',
  'newPageDialog.exists': 'Eine Seite namens “{{title}}” existiert bereits.',
  'newPageDialog.aliasExists': '“{{alias}}” ist ein Alias von “{{title}}”.',
  'newPageDialog.aliasOf': 'Alias: {{alias}}',
  'newPageDialog.open': 'Öffnen',
  'newPageDialog.openPage': '{{title}} öffnen',
  'newPageDialog.openExisting': 'Diese öffnen',
  'newPageDialog.create': 'Erstellen',
  'newPageDialog.cancel': 'Abbrechen',
  'pages.nameTieRenamed_one':
    '“{{from}}” wurde in “{{to}}” umbenannt: Eine andere Seite in diesem Bereich hatte bereits diesen Namen.',
  'pages.nameTieRenamed_other':
    '{{count}} Seiten umbenannt, deren Namen bereits eine andere Seite in ihrem Bereich trug. Der Verlauf listet jede Umbenennung auf.',
  'pageTree.pagesIn': 'Seiten in {{path}}',
  'pagesTree.title': 'Enthaltene Seiten',
  'pagesTree.empty': 'Keine Unterseiten.',
  'pagesTree.ariaLabel': 'Unterseiten von {{title}}',
}
