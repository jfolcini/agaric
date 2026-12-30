/**
 * i18n namespace: boot — German (`de`).
 *
 * Mirrors `src/lib/i18n/boot.ts` key for key, in the same order.
 */

export const boot: Record<string, string> = {
  'boot.starting': 'Agaric wird gestartet…',
  'boot.failedToStart': 'Agaric konnte deine Notizen nicht öffnen',
  'boot.failedToStartHint':
    'Vielleicht ist mit ihnen alles in Ordnung. Versuche es erneut oder kehre zu einem täglichen Schnappschuss zurück.',
  'boot.failedToStartHintPhone':
    'Vielleicht ist mit ihnen alles in Ordnung. Entferne Agaric aus den zuletzt verwendeten Apps und öffne es erneut.',
  'boot.preparingNotes':
    'Deine Notizen werden vorbereitet… Nach einem Update kann das ein paar Minuten dauern. Lass Agaric geöffnet.',
  'boot.recoveredDrafts_one': '{{count}} ungespeicherter Entwurf wiederhergestellt',
  'boot.recoveredDrafts_other': '{{count}} ungespeicherte Entwürfe wiederhergestellt',
  'boot.showDetailsButton': 'Details anzeigen',
  'boot.hideDetailsButton': 'Details ausblenden',
  'boot.copyDiagnosticsLabel': 'Diagnosedaten kopieren',
  'boot.copiedLabel': 'Kopiert!',
  'boot.recoveryDegradedBody':
    'Deine Notizen sind sicher, aber die letzten Änderungen fehlen vielleicht, bis du neu startest.',
  'boot.syncQuarantinedBody_one':
    '{{count}} Änderung von einem anderen Gerät konnte nicht übernommen werden. Sie wurde aufbewahrt und ist nicht verloren.',
  'boot.syncQuarantinedBody_other':
    '{{count}} Änderungen von einem anderen Gerät konnten nicht übernommen werden. Sie wurden aufbewahrt und sind nicht verloren.',
  'boot.restoreGivenUp':
    'Der Schnappschuss wurde nicht wiederhergestellt, und deine Notizen sind wie zuvor. Was es verhindert hat: {{reason}}. Der Schnappschuss: {{snapshot}}',
  'boot.spacesLoadFailed':
    'Agaric konnte deine Bereiche nicht lesen. Schließe die App und öffne sie erneut.',
  'welcome.title': 'Willkommen bei Agaric',
  'welcome.description':
    'Notizen, ein tägliches Journal und Aufgaben an einem Ort. Alles bleibt auf deinen Geräten.',
  'welcome.getStarted': 'Losschreiben',
  'welcome.examplePage': 'Eine Beispielseite ansehen',
  'welcome.examplePageDesc': 'Links, Tags und Aufgaben zum Ausprobieren.',
  'welcome.importNotes': 'Meine Notizen mitbringen',
  'welcome.importNotesDesc':
    'Aus Obsidian, Logseq, Notion, Evernote, Joplin oder Markdown-Dateien.',
  'welcome.pairDevice': 'Mein anderes Gerät verbinden',
  'welcome.pairComputer': 'Mit meinem Computer verbinden',
  'welcome.pairDesc': 'Hält beide auf demselben Stand.',
  'welcome.examplePageFailed': 'Beispielseite konnte nicht erstellt werden',
  'welcome.examplePageTitle': 'Hier starten',
  'welcome.exampleIdeasTitle': 'Ideen',
  'welcome.exampleIdeasLine': 'Zeilen, die hierher verlinken, stehen weiter unten.',
  'welcome.exampleTagName': 'Beispiel',
  'welcome.exampleBlock': 'Diese Zeile ist ein Block. Drücke die Eingabetaste für einen weiteren.',
  'welcome.exampleTask': 'Hake dieses Kästchen ab.',
  'welcome.exampleDue': 'Diese Aufgabe ist heute fällig. Klicke auf das Datum, um es zu ändern.',
  'welcome.exampleDueTouch':
    'Diese Aufgabe ist heute fällig. Tippe auf das Datum, um es zu ändern.',
  'welcome.exampleUnder': 'Zeilen können unter anderen Zeilen stehen.',
  'welcome.exampleIndent': 'Umschalt+Tab rückt diese Zeile aus, Tab rückt sie wieder ein.',
  'welcome.exampleIndentTouch':
    'Wische nach links, um diese Zeile auszurücken, und nach rechts, um sie wieder einzurücken.',
  'welcome.exampleSlash':
    'Tippe in einer neuen Zeile /, um alles Mögliche hinzuzufügen: eine Überschrift, eine Tabelle, ein Foto.',
  'welcome.exampleLink': 'Das ist ein Link: {{ideas}}. Tippe [[ für einen eigenen.',
  'welcome.exampleTags': 'Tags sammeln Zeilen von überall: {{tag}}.',
  'welcome.exampleUndo':
    'Etwas gelöscht? Rückgängig holt es zurück, und der Papierkorb bewahrt es auch auf.',
  'welcome.exampleUndoTouch':
    'Etwas gelöscht? Rückgängig steckt im ⋯ der Symbolleiste, und der Papierkorb bewahrt es auch auf.',
  'welcome.exampleDone':
    'Fertig? Verschiebe diese Seite und die Seite „Ideen“, jeweils über das Menü ⋮, in den Papierkorb.',

  'gestures.coachmark.title': 'Zwei Gesten, die sich lohnen',
  'gestures.coachmark.dismiss': 'Verstanden',
  'gestures.swipe.title': 'Eine Zeile wischen',
  'gestures.swipe.desc':
    'Wische nach rechts, um eine Zeile einzurücken, und nach links, um sie auszurücken. Wische weiter nach links, um sie zu löschen.',
  'gestures.longPress.title': 'Eine Zeile gedrückt halten',
  'gestures.longPress.desc':
    'Halte eine Zeile gedrückt und ziehe sie, um sie zu verschieben, oder lass los, um ihr Menü zu öffnen.',
  'help.referenceTitle': 'Tastenkürzel und Syntax',
  'help.referenceDescription': 'Alle Tastenkürzel und was du in einer Zeile tippen kannst.',
  'help.guideTitle': 'Schreibhilfe',
  'help.guideDescription': 'Was du in einer Zeile tippen kannst und was daraus wird.',
  'help.referenceButton': 'Öffnen',
  'help.referenceButtonLabel': '{{name}} öffnen',
  'help.howToTitle': 'Anleitungen',
  'help.howToDescription':
    'Wie du ein Journal führst, deine Notizen verlinkst oder deine Aufgaben planst, Schritt für Schritt. Sie öffnen sich im Browser, auf Englisch.',
  'help.reportBugTitle': 'Fehler melden',
  'help.reportBugDescription':
    'Schick uns, was passiert ist, und wenn du möchtest die aktuellen Protokolle dieses Geräts.',
  'help.reportBugButton': 'Fehler melden',
  'help.updateTitle': 'Aktualisierungen',
  'help.updateDescription':
    'Agaric sucht beim Start automatisch nach Updates. Du kannst auch manuell danach suchen.',
  'help.updateCheckNowButton': 'Jetzt nach Updates suchen',
  'help.updateCheckingLabel': 'Wird gesucht...',
  'help.updateLastCheckedLabel': 'Zuletzt geprüft {{ago}}',
  'help.updateLastCheckedNever': 'Noch nie geprüft',
  'help.updateUpToDateLabel': 'Auf dem neuesten Stand (v{{version}})',
  'help.updateUpToDateLabelNoVersion': 'Auf dem neuesten Stand',
  'help.updateAvailableStatus': 'Update verfügbar: v{{version}}',
  'help.updateCheckFailedLabel': 'Die Suche nach Updates hat nicht geklappt. Bist du online?',
  'help.updateTryAgain': 'Erneut versuchen',
  'help.version': 'Version {{version}}',
  'help.copyVersion': 'Version kopieren',
  'help.versionCopied': 'Version kopiert',
  'help.versionCopyFailed': 'Die Version konnte nicht kopiert werden',
  'help.updateAvailableToast': 'Agaric {{version}} ist verfügbar',
  'help.updateInstallActionLabel': 'Installieren & neu starten',
  'help.updateLaterActionLabel': 'Später',
  'help.updateNoneFoundToast': 'Du hast die neueste Version',
  'help.updateInstallFailedToast': 'Installation des Updates fehlgeschlagen',
  'help.updateInstallFailedReason': 'Installation des Updates fehlgeschlagen: {{reason}}',
  'help.updateMobileHint':
    'Einmal am Tag sucht Agaric nach einer neueren Version; installiere sie von der GitHub-Releases-Seite.',
  'help.updateOpenReleasesButton': 'Releases-Seite öffnen',
  'help.updatePackageManagedHint':
    'Updates erhältst du über den App-Store oder Paketmanager, mit dem du Agaric installiert hast.',
}
