/**
 * i18n namespace: page-source — German (`de`).
 *
 * Mirrors `src/lib/i18n/page-source.ts` key for key, in the same order.
 */

export const pageSource: Record<string, string> = {
  'pageSource.edit': 'Als Markdown bearbeiten',
  'pageSource.editorLabel': 'Markdown-Quelltext',
  'pageSource.blockMenuTip': 'Aktionen für den Block am Cursor',
  'pageSource.hintTouch':
    'Eine Leerzeile trennt Blöcke; Listeneinträge brauchen keine. „Neue Zeile“ in der Symbolleiste beginnt eine neue Zeile im selben Block. Löschst du die Zeilen eines Blocks, wird er gelöscht, und beim Zusammenführen zweier Blöcke wird der zweite gelöscht.',
  'pageSource.hint':
    'Eine Leerzeile trennt Blöcke; Listeneinträge brauchen keine. Die Eingabetaste beginnt einen neuen Block und Umschalt+Eingabe eine neue Zeile im selben Block. Jeder Block behält beim Bearbeiten seine ID, und ein Block, den du ausschneidest und wieder einfügst, wird verschoben. Löschst du die Zeilen eines Blocks, wird er gelöscht, und beim Zusammenführen zweier Blöcke wird der zweite gelöscht. Esc verlässt den Editor und fragt vorher nach, wenn du etwas geändert hast.',
  'pageSource.draftRestored': 'Deine nicht gespeicherten Änderungen wurden wiederhergestellt.',
  'pageSource.ulidHint': 'Verweist auf {{title}}',
  'pageSource.ulidHintDeleted': 'Verweist auf {{title}}, gelöscht oder nicht vorhanden',
  'pageSource.unresolvedTokens_one': '{{count}} Verweis zeigt ins Leere: {{tokens}}',
  'pageSource.unresolvedTokens_other': '{{count}} Verweise zeigen ins Leere: {{tokens}}',
  'pageSource.legacyDraft':
    'Nicht gespeicherte Änderungen aus einer früheren Version von "Als Markdown bearbeiten" können hier nicht geöffnet werden. Kopiere daraus, was du brauchst: Speichern, Verwerfen oder Bearbeiten des Markdowns dieser Seite ersetzt sie.',
  'pageSource.copyLegacyDraft': 'Frühere Änderungen kopieren',
  'pageSource.legacyDraftCopied': 'Frühere Änderungen kopiert',
  'pageSource.copyFailed': 'Die früheren Änderungen konnten nicht kopiert werden',
  'pageSource.loadFailed': 'Der Markdown-Quelltext konnte nicht geladen werden',
  'pageSource.saveFailed': 'Der Markdown-Quelltext konnte nicht gespeichert werden',
  'pageSource.saved': 'Markdown gespeichert',
  'pageSource.countDeleted_one': '{{count}} Block gelöscht',
  'pageSource.countDeleted_other': '{{count}} Blöcke gelöscht',
  'pageSource.countCreated_one': '{{count}} erstellt',
  'pageSource.countCreated_other': '{{count}} erstellt',
  'pageSource.countEdited_one': '{{count}} bearbeitet',
  'pageSource.countEdited_other': '{{count}} bearbeitet',
  'pageSource.countMoved_one': '{{count}} verschoben',
  'pageSource.countMoved_other': '{{count}} verschoben',
  'pageSource.reportCreated': 'Erstellt:',
  'pageSource.reportWarnings': 'Anders gespeichert als geschrieben:',
  'pageSource.undoStale':
    'Die Seite hat sich nach dem Speichern geändert, daher lässt sich das Speichern hier nicht mehr rückgängig machen',
  'pageSource.discardTitle': 'Änderungen verwerfen?',
  'pageSource.discardBody':
    'Deine Änderungen am Markdown sind nicht gespeichert. Wenn du sie verwirfst, bleibt die Seite unverändert.',
  'pageSource.discard': 'Verwerfen',
  'pageSource.deleteAllTitle': 'Alle Blöcke dieser Seite löschen?',
  'pageSource.deleteAllBody':
    'Der Quelltext ist leer, daher löscht das Speichern alle Blöcke dieser Seite sowie ihre Eigenschaften, Aliasse und Tags.',
  'pageSource.deleteAll': 'Alle löschen',
  'pageSource.conflictTitle': 'Diese Seite wurde geändert',
  'pageSource.conflictDescription':
    'Seit du den Quelltext geöffnet hast, wurde Folgendes an anderer Stelle geändert:',
  'pageSource.onlyOrderChanged': 'Nur die Reihenfolge der Blöcke hat sich geändert.',
  'pageSource.changeAdded': 'Hinzugefügt:',
  'pageSource.changeRemoved': 'Entfernt:',
  'pageSource.changeChanged': 'Geändert:',
  'pageSource.view': 'Anzeigen',
  'pageSource.modeEdit': 'Bearbeiten',
  'pageMode.switchLabel': 'Bearbeitungsmodus',
  'pageMode.blocks': 'Blöcke',
  'pageMode.page': 'Seite',
  'pageMode.pageHint': 'Die ganze Seite als ein Dokument bearbeiten',
  'pageMode.editAsPage': 'Als Seite bearbeiten',
  'pageMode.editAsBlocks': 'Als Blöcke bearbeiten',
  'pageMode.editorLabel': 'Seitentext',

  'pageMode.todoToggleTip': 'TODO setzen oder entfernen',
  'pageMode.saveFailed':
    'Einige Änderungen an dieser Seite konnten noch nicht gespeichert werden. Dein Text bleibt erhalten und wird bei deiner nächsten Bearbeitung erneut gespeichert.',
  'pageMode.saveFailedCopyNow':
    'Einige Änderungen an dieser Seite konnten nicht gespeichert werden, und es konnte keine Sicherheitskopie deines Textes angelegt werden. Kopiere ihn jetzt.',
  'pageMode.placeholder':
    'Tippe [[ zum Verknüpfen, @ zum Taggen, (( für einen Blockverweis · Umschalt+Eingabe für einen Zeilenumbruch',
  'pageMode.footerHint.markdown': 'Unterstützt Markdown',
  'pageMode.footerHint.commands': 'Tippe / für Befehle',
  'referenceSheet.markdown.title': 'Markdown',
  'referenceSheet.markdown.description': 'Was du tippen kannst und was daraus wird.',
  'referenceSheet.markdown.filter': 'Markdown filtern',
  'referenceSheet.commands.title': 'Slash-Befehle',
  'referenceSheet.commands.description': 'Tippe / in den Text, dann den Namen eines Befehls.',
  'referenceSheet.commands.filter': 'Befehle filtern',
  'referenceSheet.noMatches': 'Keine Treffer für “{{filter}}”',
  'pageMode.keptAsNew_one':
    'Ein Block, den du bearbeitet hast, wurde an anderer Stelle gelöscht. Dein Text bleibt als neuer Block erhalten.',
  'pageMode.keptAsNew_other':
    '{{count}} Blöcke, die du bearbeitet hast, wurden an anderer Stelle gelöscht. Dein Text bleibt als neue Blöcke erhalten.',
  'pageMode.switchedToBlocks': '{{reason}} Diese Seite ist wieder im Blockmodus.',
  'pageMode.linkActions': 'Link-Aktionen',
  'pageMode.codeActions': 'Codeblock-Aktionen',
  'pageMode.codeCopy': 'Code kopieren',
  'pageMode.codeCopied': 'Code in die Zwischenablage kopiert',
  'pageMode.codeCopyFailed': 'Der Code konnte nicht kopiert werden',
  'pageMode.blocked.overCap':
    'Der Seitenmodus öffnet Seiten mit bis zu {{cap}} Blöcken; diese hat {{blocks}}.',
  'pageMode.blockedInfo': 'Warum der Seitenmodus nicht verfügbar ist',
  'pageSource.preview': 'Vorschau',
  'pageSource.changes': 'Änderungen',
  'pageSource.saveChanges_one': 'Speichern ({{count}} Änderung)',
  'pageSource.saveChanges_other': 'Speichern ({{count}} Änderungen)',
  'pageSource.noChanges': 'Noch keine Änderungen am Markdown.',
  'pageSource.previewEmpty': 'So gespeichert hat die Seite keine Blöcke.',
  'pageSource.unchangedLines_one': '{{count}} unveränderte Zeile',
  'pageSource.unchangedLines_other': '{{count}} unveränderte Zeilen',
  'pageSource.keepEditing': 'Weiter bearbeiten',
  'pageSource.merge': 'Zusammenführen',
  'pageSource.mergeHint':
    '"Zusammenführen" speichert deinen Text zusammen mit den Änderungen, die an anderer Stelle vorgenommen wurden. Wurde ein Block hier und dort unterschiedlich geändert, bleiben beide Versionen erhalten.',
  'pageSource.overwrite': 'Überschreiben',
  'pageSource.overwriteWarning':
    '"Überschreiben" gibt deinem Text Vorrang vor allem, was seit dem Öffnen an anderer Stelle geändert wurde: Dortige Bearbeitungen werden zurückgesetzt, dort hinzugefügte Blöcke gelöscht, dort gelöschte Blöcke kommen als neue Kopien zurück, und eine dort umbenannte Seite wird unter ihrem alten Namen verknüpft, wodurch eine neue Seite entsteht.',
}
