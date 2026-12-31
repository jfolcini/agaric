/**
 * i18n namespace: errors — German (`de`).
 *
 * Mirrors `src/lib/i18n/errors.ts` key for key, in the same order.
 */

export const errors: Record<string, string> = {
  'empty.noBlocks':
    'Noch keine Blöcke. Klicke unten auf + Block hinzufügen, um mit dem Schreiben zu beginnen.',
  'empty.noPages': 'Noch keine Seiten. Erstelle eine, um loszulegen.',
  'loadMore.progress': '{{loaded}} von {{total}} geladen',
  'error.generic': 'Etwas ist schiefgelaufen',
  'error.loadFailed': 'Daten konnten nicht geladen werden',
  'error.spacesLoadFailed': 'Bereiche konnten nicht aktualisiert werden',
  'error.saveFailed': 'Speichern fehlgeschlagen',
  'error.blockNotSaved':
    'Dieser Block konnte nicht gespeichert werden. Dein Text bleibt darin stehen, als „Nicht gespeichert“ markiert, und wird bei deiner nächsten Bearbeitung oder beim Verlassen der Seite erneut gespeichert.',
  'error.blockNotSavedNoDraft':
    'Dieser Block konnte nicht gespeichert werden, und es konnte keine Sicherheitskopie deines Textes angelegt werden. Er steht nur noch auf dem Bildschirm: Kopiere ihn jetzt.',
  'error.copyMyText': 'Meinen Text kopieren',
  'error.createBlockFailed': 'Block konnte nicht erstellt werden',
  'error.blockNotFound': 'Dieser Block wurde auf der Seite nicht gefunden',
  'error.sectionCrashed': '{{section}}: Es ist ein Fehler aufgetreten',
  'error.unexpected': 'Ein unerwarteter Fehler ist aufgetreten',
  'storage.full':
    'Der Datenträger ist voll, daher werden Änderungen nicht gespeichert. Gib etwas Speicherplatz frei und versuche es dann erneut.',
  'storage.readOnly':
    'Agaric kann nicht in seinen Datenordner schreiben, daher werden Änderungen nicht gespeichert. Prüfe, ob der Ordner und sein Datenträger beschreibbar sind.',
  'storage.corrupt':
    'Die Datenbank ist beschädigt, daher schlagen einige Aktionen fehl. Exportiere deine Notizen (Einstellungen › Daten), bevor du etwas anderes änderst.',
  'errorBoundary.dataSafe': 'Deine Daten sind sicher — "Erneut versuchen" lädt diese Ansicht neu.',
  'errorBoundary.section.pageEditor': 'Seiteneditor',
  'errorBoundary.section.sidePane': 'Seitenbereich',
  'errorBoundary.section.tabBar': 'Tab-Leiste',
  'errorBoundary.section.quickAccess': 'Schnellzugriff',
  'errorBoundary.section.findInPage': 'Auf der Seite suchen',
  'errorBoundary.section.commandPalette': 'Befehlspalette',
  'errorBoundary.section.searchSheet': 'Suchfenster',
  'errorBoundary.section.keyboardShortcuts': 'Tastenkürzel',
  'errorBoundary.section.welcome': 'Willkommen',
  'errorBoundary.section.gestureCoachMark': 'Gesten-Hinweis',
  'errorBoundary.section.bugReport': 'Fehlerbericht',
  'errorBoundary.section.bottomBar': 'Untere Leiste',
  'errorBoundary.section.quickCapture': 'Schnellerfassung',
  'errorBoundary.section.newPage': 'Neue Seite',
  'errorBoundary.section.newMeeting': 'Neue Besprechung',
  'errorBoundary.section.syncSetup': 'Sync-Einrichtung',
  'errorBoundary.section.notifications': 'Benachrichtigungen',
  'error.loadBlocksFailed': 'Blöcke konnten nicht geladen werden',
  'error.pageNotInCurrentSpace': 'Diese Seite wurde in einen anderen Bereich verschoben',
  'error.pageInTrash': 'Diese Seite liegt im Papierkorb',
  'error.deleteBlockFailed': 'Block konnte nicht gelöscht werden',
  'error.reorderBlockFailed': 'Block konnte nicht neu angeordnet werden',
  'error.moveBlockFailed': 'Block konnte nicht verschoben werden',
  'error.indentBlockFailed': 'Block konnte nicht eingerückt werden',
  'error.maxNestingReached': 'Maximale Verschachtelungstiefe erreicht',
  'error.dedentBlockFailed': 'Block konnte nicht ausgerückt werden',
  'error.moveBlockUpFailed': 'Block konnte nicht nach oben verschoben werden',
  'error.moveBlockDownFailed': 'Block konnte nicht nach unten verschoben werden',
  'error.createPageFailed': 'Seite konnte nicht erstellt werden',
  'error.pasteBlocksFailed': 'Blöcke konnten nicht eingefügt werden',
  'error.settingsSaveFailed':
    'Deine Änderungen konnten nicht lokal gespeichert werden — der lokale Speicher ist möglicherweise voll',
  'error.internal': 'Etwas ist schiefgelaufen.',
  'error.copyDetails': 'Details kopieren',
  'errorCode.invalidGlob': 'Dieses Seitennamen-Muster ist ungültig.',
  'errorCode.invalidRegex': 'Dieser reguläre Ausdruck ist ungültig.',
  'errorCode.invalidDateFilter':
    'Dieser Datumsfilter ist ungültig. Verwende Daten im Format YYYY-MM-DD, mit dem Beginn eines Zeitraums vor seinem Ende.',
  'errorCode.requiresRefresh':
    'Das hat sich seit dem Laden geändert. Lade es neu und versuche es erneut.',
  'errorCode.invalidRepeatRule':
    'Diese Wiederholungsregel ist ungültig. Verwende `daily`, `weekly`, `monthly`, `yearly` oder `+Nd` / `+Nw` / `+Nm` / `+Ny` mit N ab 1, optional mit vorangestelltem `.+` (ab dem Erledigen zählen) oder `++` (bis heute nachholen).',
  'errorCode.duplicateAgentName': 'Ein anderer Agent hat bereits diesen Namen.',
  'errorCode.builtinPropertyLocked':
    'Diese Eigenschaft ist integriert und kann daher nicht geändert werden.',
  'errorCode.unacknowledgedPropertyLoss':
    'Die Werte haben sich seit der Vorschau geändert. Sieh dir die Vorschau erneut an, bevor du bestätigst.',
  'errorCode.moveUnderItself':
    'Ein Block kann nicht auf eine Seite verschoben werden, die unter ihm liegt.',
  'errorCode.moveTooDeep': 'Die Blöcke wären zu tief verschachtelt, daher wurde nichts verschoben.',
  'errorCode.alreadyReversed': 'Das ist bereits rückgängig gemacht.',
  'errorCode.mirrorFolderNotEmpty':
    'Dieser Ordner enthält Dateien. Wähle einen leeren Ordner oder einen, in den dieses Gerät schon spiegelt.',
  'errorCode.mirrorFolderOtherDevice':
    'Dieser Ordner ist der Spiegel eines anderen Geräts. Jedes Gerät braucht einen eigenen Ordner.',
  'errorCode.mirrorFolderHoldsData':
    'Dieser Ordner enthält Agarics eigene Daten oder liegt darin. Wähle einen anderen.',
  'errorCode.batchTooLarge':
    'Das ist mehr, als sich mit einem Schritt rückgängig machen lässt, deshalb wurde nichts geändert. Mach es in kleineren Teilen.',
}
