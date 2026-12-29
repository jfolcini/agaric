/**
 * i18n namespace: tags — German (`de`).
 *
 * Mirrors `src/lib/i18n/tags.ts` key for key, in the same order.
 */

export const tags: Record<string, string> = {
  'tags.loadFailed': 'Deine Tags konnten nicht geladen werden',
  'tags.nameTooLong': 'Der Tag-Name muss kürzer als 100 Zeichen sein',
  'tags.duplicateName': 'Ein Tag mit diesem Namen existiert bereits.',
  'tags.nameHasWhitespace':
    'Ein Tag-Name darf keine Leerzeichen enthalten. Verwende stattdessen -, wie in deep-work.',
  'tags.renameSuccess': 'Tag erfolgreich umbenannt.',
  'tags.renameFailed': 'Tag konnte nicht umbenannt werden',
  'tags.renameTitle': 'Tag umbenennen',
  'tags.renameDescription': 'Gib einen neuen Namen für diesen Tag ein.',
  'tags.renamePlaceholder': 'Tag-Name',
  'tags.deleteTitle': 'Tag „{{name}}“ löschen?',
  'tags.deleteDescription_one':
    'Er wird von {{count}} Block entfernt. Das kann nicht rückgängig gemacht werden.',
  'tags.deleteDescription_other':
    'Er wird von {{count}} Blöcken entfernt. Das kann nicht rückgängig gemacht werden.',
  'tags.deleteConfirm': 'Tag löschen',
  'tagList.empty': 'Noch keine Tags. Gib oben einen Namen ein, um einen zu erstellen.',
  'taggedItems.title': 'Titel',
  'taggedItems.includeNested': 'Verschachtelte Tags einbeziehen',
  'taggedItems.alsoTagged': 'Außerdem getaggt {{n}}',
  'taggedItems.new': 'Neu',
  'taggedItems.newPage': 'Neue Seite mit #{{name}}',
  'taggedItems.pageTagged': '{{title}} gab es schon und hat jetzt #{{name}}',
  'taggedItems.pageHadTag': '{{title}} hat #{{name}} schon',
  'taggedItems.tagFailed':
    '{{title}} hat #{{name}} nicht bekommen. Die Seite gibt es ohne den Tag.',
  'taggedItems.pages': 'Seiten',
  'taggedItems.blocks': 'Blöcke',
  'taggedItems.blocksIn': 'Blöcke in {{title}}',
  'taggedItems.nothing':
    'Noch hat nichts diesen Tag. Schreibe {{tag}} in eine Notiz, um ihn zu verwenden.',
  'taggedItems.loadFailed': 'Die Elemente mit diesem Tag konnten nicht geladen werden.',
  'taggedItems.tableSaveFailed': 'Die Tabelle konnte nicht gespeichert werden.',
  'taggedItems.columnsOfTag': 'Spalten wie beim Tag aufgeführt',
  'taggedItems.noChildren': 'Keine untergeordneten Blöcke.',
  'taggedItems.moreChildren_one': '{{count}} weiterer Block — öffne den Block, um ihn zu sehen',
  'taggedItems.moreChildren_other': '{{count}} weitere Blöcke — öffne den Block, um sie zu sehen',
  'taggedItems.searchUnder': 'Alles unter #{{name}} durchsuchen',
  'tagNotes.title': 'Notizen',
  'tagNotes.add': 'Notizen zu diesem Tag hinzufügen',
  'tagNotes.createFailed': 'Die Notizen dieses Tags konnten nicht angelegt werden',
  'tagNotes.loadFailed': 'Die Notizen dieses Tags konnten nicht geladen werden',
  'tagNotes.openTag': 'Notizen zum Tag #{{name}}',
  'tags.pageTitleReserved':
    'Seiten unter "Tag/" gehören zu ihren Tags. Erstelle den Tag oder benenne ihn um.',
  'tags.linkPageDashed': '{{title}} verlinkt: Ein Tag-Name enthält keine Leerzeichen',
  'tags.pageTitleTaken':
    'Ein Tag und seine Notizseite werden gemeinsam umbenannt, und eine andere Seite oder ein anderer Tag trägt diesen Namen bereits. Benenne diese zuerst um oder lösche sie.',
  'tags.addFailed': 'Tag konnte nicht hinzugefügt werden',
  'tags.deleteFailed': 'Tag konnte nicht gelöscht werden',
  'tags.purgeFailed': 'Der Tag liegt im Papierkorb: Er konnte nicht endgültig gelöscht werden',
  'tags.createFailed': 'Tag konnte nicht erstellt werden',
  'tagList.deleteTagLabel': 'Tag löschen',
  'tagList.renameTagLabel': 'Tag umbenennen',
  'tagList.renameInputLabel': 'Neuer Tag-Name',
  'tagList.tagActions': 'Aktionen für {{name}}',
  'tagList.colorTagLabel': 'Tag-Farbe festlegen',
  'tagList.colorPaletteLabel': 'Farbpalette',
  'tagList.color.emerald': 'Smaragd',
  'tagList.color.blue': 'Blau',
  'tagList.color.violet': 'Violett',
  'tagList.color.amber': 'Bernstein',
  'tagList.color.rose': 'Rosenrot',
  'tagList.color.slate': 'Schiefer',
  'tagList.color.orange': 'Orange',
  'tagList.customColorLabel': 'Eigene Farbe',
  'tagList.hexColorLabel': 'Hex-Farbe',
  'tagList.hexColorInvalid': 'Gib eine Hex-Farbe ein, etwa #3b82f6',
  'tagList.clearColor': 'Farbe entfernen',
  'tagList.fieldLabel': 'Tag finden oder erstellen',
  'tagList.sortMostUsed': 'Am meisten verwendet',
}
