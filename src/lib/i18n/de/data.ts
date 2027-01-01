/**
 * i18n namespace: data — German (`de`).
 *
 * Mirrors `src/lib/i18n/data.ts` key for key, in the same order.
 */

export const data: Record<string, string> = {
  'data.importTitle': 'Importieren',
  'data.importDesc':
    'Importiere Markdown-, Text- und Org-Dateien, Logseq-Graphen, Obsidian-Vaults, Notion-Exporte sowie Evernote- und Joplin-Notizen als Seiten.',
  'data.importButton': 'Dateien auswählen',
  'data.importFolderButton': 'Ordner importieren',
  'data.importObsidianButton': 'Obsidian-Vault importieren',
  'data.importEnexButton': 'Evernote importieren (.enex)',
  'data.importEnexParseFailed':
    '{{name}} konnte nicht gelesen werden: kein gültiger Evernote-Export.',
  'data.importJexButton': 'Joplin importieren (.jex)',
  'data.importJexParseFailed': '{{name}} konnte nicht gelesen werden: kein gültiger Joplin-Export.',
  'data.importEnexNoteLinks_one':
    '{{count}} Evernote-Notizlink bleibt ein Evernote-Link: Sein Text nennt keine Notiz in seiner Datei.',
  'data.importEnexNoteLinks_other':
    '{{count}} Evernote-Notizlinks bleiben Evernote-Links: Ihr Text nennt keine Notiz in ihrer Datei.',
  'data.importJexSkipped_one': '{{count}} unlesbares oder verschlüsseltes Element übersprungen.',
  'data.importJexSkipped_other': '{{count}} unlesbare oder verschlüsselte Elemente übersprungen.',
  'data.importFolderSkipped_one':
    '{{count}} Datei übersprungen, die weder eine Notiz noch ein Bild oder PDF ist.',
  'data.importFolderSkipped_other':
    '{{count}} Dateien übersprungen, die weder Notizen noch Bilder oder PDFs sind.',
  'data.importZipSkipped_one':
    'Dieser Ordner enthält eine .zip-Datei, die nicht gelesen wurde. Entpacke sie und wähle dann den Ordner darin.',
  'data.importZipSkipped_other':
    'Dieser Ordner enthält {{count}} .zip-Dateien, die nicht gelesen wurden. Entpacke sie und wähle dann den Ordner darin.',
  'data.importLogseqQueriesKept_one':
    '{{count}} Logseq-Abfrage hat hier keine Entsprechung und wurde als Codeblock zum Nachbauen beibehalten.',
  'data.importLogseqQueriesKept_other':
    '{{count}} Logseq-Abfragen haben hier keine Entsprechung und wurden als Codeblöcke zum Nachbauen beibehalten.',
  'data.importNotionDatabases_one':
    '{{count}} Notion-Datenbanktabelle (.csv) übersprungen; ihre Zeilen werden als Seiten importiert.',
  'data.importNotionDatabases_other':
    '{{count}} Notion-Datenbanktabellen (.csv) übersprungen; ihre Zeilen werden als Seiten importiert.',
  'data.importBibliographyButton': 'Bibliografie importieren (.bib/.json)',
  'data.importFilesLabel': 'Markdown-, Text- oder Org-Dateien',
  'data.importFolderLabel': 'Ordner (Logseq-Graph, Notion-Export oder beliebiger Markdown-Ordner)',
  'data.importObsidianLabel': 'Obsidian-Vault',
  'data.importEnexLabel': 'Evernote',
  'data.importJexLabel': 'Joplin',
  'data.importBibliographyLabel': 'Bibliografie',
  'data.importBibliographyResult_one':
    '{{count}} Referenzseite importiert ({{skipped}} übersprungen)',
  'data.importBibliographyResult_other':
    '{{count}} Referenzseiten importiert ({{skipped}} übersprungen)',
  'data.importBibliographyUnsupported':
    '{{name}} kann nicht importiert werden: Nur .bib- und .json-Bibliografiedateien werden unterstützt.',
  'data.importBibliographyEmpty': '{{name}} kann nicht importiert werden: Die Datei ist leer.',
  'data.importCancelButton': 'Abbrechen',
  'data.importStopping': 'Wird gestoppt...',
  'data.importCancelled_one': 'Import abgebrochen — {{count}} Datei importiert.',
  'data.importCancelled_other': 'Import abgebrochen — {{count}} Dateien importiert.',
  'data.importTargetSpace': 'Importieren in: {{name}}',
  'data.importViewAction': 'Anzeigen',
  'data.importingMessage': 'Wird importiert...',
  'data.importSpaceNotReady': 'Wähle vor dem Import einen Bereich aus.',
  'data.importAlreadyRunning':
    'Ein anderer Import läuft noch. Warte, bis er fertig ist, oder brich ihn zuerst ab.',
  'data.importingProgress': 'Datei {{index}} von {{total}} wird importiert: {{name}}',
  'data.importingProgressDetail': '{{blocks}} Blöcke · {{bytes}} verarbeitet',
  'data.importingBlocks': 'Block {{done}} von {{total}}',
  'data.importedBlocks_one': '{{count}} Block',
  'data.importedBlocks_other': '{{count}} Blöcke',
  'data.importedMessage_one': '{{blocks}} aus {{count}} Datei importiert',
  'data.importedMessage_other': '{{blocks}} aus {{count}} Dateien importiert',
  'data.importedNotesMessage_one': '{{blocks}} aus {{count}} Notiz importiert',
  'data.importedNotesMessage_other': '{{blocks}} aus {{count}} Notizen importiert',
  'data.importResultSummary_one': '“{{title}}” importiert: {{count}} Block',
  'data.importResultSummary_other': '“{{title}}” importiert: {{count}} Blöcke',
  'data.importResultProperties_one': '{{count}} Eigenschaft',
  'data.importResultProperties_other': '{{count}} Eigenschaften',
  'data.importResultPages_one': '{{count}} Seite importiert',
  'data.importResultPages_other': '{{count}} Seiten importiert',
  'data.importResultBlocks_one': '{{count}} Block',
  'data.importResultBlocks_other': '{{count}} Blöcke',
  'data.importNoContent': 'Es wurde kein Inhalt importiert.',
  'data.importUpToDate': 'Bereits auf dem neuesten Stand',
  'data.importAllFailed_one': '{{count}} Datei konnte nicht importiert werden.',
  'data.importAllFailed_other': 'Alle {{count}} Dateien konnten nicht importiert werden.',
  'data.importFailuresHeading_one': '{{count}} Datei konnte nicht importiert werden',
  'data.importFailuresHeading_other': '{{count}} Dateien konnten nicht importiert werden',
  'data.importWarningsHeading_one': '{{count}} Warnung',
  'data.importWarningsHeading_other': '{{count}} Warnungen',
  'data.importFailedFile': '{{name}} konnte nicht importiert werden',
  'data.importFailedFileDetail': '{{name}} konnte nicht importiert werden: {{reason}}',
  'data.importLinkingFailed':
    'Die Links zwischen den importierten Notizen konnten nicht vervollständigt werden: {{reason}}',
  'data.importSpaceFileFailed':
    'Die Datei .agaric/space.json des Exports konnte nicht wiederhergestellt werden: {{reason}}',
  'data.importTimeDropped': '{{name}}: „{{line}}“ wurde als Tag gelesen, ohne die Uhrzeit.',
  'data.importNameKeptAsText':
    '{{name}}: „{{line}}“ blieb als Text stehen: Keine Eigenschaft kann so heißen.',
  'data.importOldEncoding':
    '{{name}} ist nicht UTF-8. Die Datei wurde als ältere Windows-Textdatei gelesen: Prüfe ihre Umlaute und Akzente.',
  'data.importBrokenLetters':
    'Einige Buchstaben von {{name}} konnten nicht gelesen werden und erscheinen als \uFFFD.',
  'data.importNoteFilesTooLarge':
    'Die Dateien einer Notiz dürfen zusammen höchstens {{limit}} groß sein.',
  'data.importPropertyDefFailed':
    'Die Eigenschaft “{{key}}” konnte nicht wiederhergestellt werden: {{reason}}',
  'data.importTagFailed': 'Der Tag “{{name}}” konnte nicht wiederhergestellt werden: {{reason}}',
  'data.importResultUpdated_one': '{{count}} vorhandene Seite aktualisiert',
  'data.importResultUpdated_other': '{{count}} vorhandene Seiten aktualisiert',
  'data.importResultUpToDate_one': '{{count}} vorhandene Seite bereits auf dem neuesten Stand',
  'data.importResultUpToDate_other': '{{count}} vorhandene Seiten bereits auf dem neuesten Stand',
  'data.importMergeTitle_one': 'Eine vorhandene Seite aktualisieren?',
  'data.importMergeTitle_other': '{{count}} vorhandene Seiten aktualisieren?',
  'data.importMergeDescription_one':
    'Eine Datei trägt den Titel dieser Seite, daher aktualisiert der Import sie direkt: Geänderte Zeilen aktualisieren ihre Blöcke, neue Zeilen fügen Blöcke hinzu, und Zeilen, die in der Datei fehlen, kommen in den Papierkorb. Im Verlauf der Seite lässt sich die Aktualisierung zurücknehmen.',
  'data.importMergeDescription_other':
    'Diese Dateien tragen die Titel vorhandener Seiten, daher aktualisiert der Import jede davon direkt: Geänderte Zeilen aktualisieren ihre Blöcke, neue Zeilen fügen Blöcke hinzu, und Zeilen, die in einer Datei fehlen, kommen in den Papierkorb. Im Verlauf einer Seite lässt sich deren Aktualisierung zurücknehmen.',
  'data.importMergeConfirm': 'Aktualisieren und importieren',
  'data.importMergeSpace': 'Im Bereich {{name}}:',
  'data.importVaultTitle_one': '{{count}} Bereich wiederherstellen?',
  'data.importVaultTitle_other': '{{count}} Bereiche wiederherstellen?',
  'data.importVaultDescription':
    'Dieser Ordner ist ein Export aller Bereiche. Die Notizen und Eigenschaftsdefinitionen jedes Bereichs werden in den gleichnamigen Bereich importiert, der erstellt wird, falls es ihn noch nicht gibt; der aktive Bereich bleibt unverändert. Verlauf, Block-IDs und der Papierkorb werden nicht wiederhergestellt.',
  'data.importVaultConfirm': 'Bereiche wiederherstellen',
  'data.importVaultExisting': '{{name}}: in den vorhandenen Bereich importiert',
  'data.importVaultNew': '{{name}}: erstellt',
  'data.importSpaceCreateFailed': 'der Bereich konnte nicht erstellt werden: {{reason}}',
  'data.importMergeCheckFailed':
    'Der Import wurde nicht ausgeführt: Die zu aktualisierenden Seiten konnten nicht gelesen werden: {{reason}}',
  'data.importShowAll': 'Alle anzeigen',
  'data.importShowLess': 'Weniger anzeigen',
  'data.importFileProgressLabel': 'Fortschritt des Dateiimports',
  'data.importBlockProgressLabel': 'Fortschritt des Blockimports',
  'data.exportTitle': 'Alle Seiten exportieren',
  'data.exportDesc': 'Lade alle Seiten als ZIP-Datei mit Markdown-Dateien herunter.',
  'data.exportButton': 'Diesen Bereich exportieren',
  'data.exportCurrentSpaceLabel': 'Aktueller Bereich',
  'data.exportAllSpacesLabel': 'Alle Bereiche',
  'data.exportSuccess': 'Exportiert als {{fileName}}',
  'data.exportFailed': 'Export fehlgeschlagen',
  'data.exportNoSpace': 'Export nicht möglich: Auf diesem Gerät ist kein Speicherplatz mehr frei.',
  'data.exportPartial': 'Export abgeschlossen, einige Elemente wurden übersprungen: {{detail}}',
  'data.exportSkippedPages_one': '{{count}} Seite übersprungen',
  'data.exportSkippedPages_other': '{{count}} Seiten übersprungen',
  'data.exportSkippedAttachments_one': '{{count}} Anhang übersprungen',
  'data.exportSkippedAttachments_other': '{{count}} Anhänge übersprungen',
  'data.exportAllSpacesDesc':
    'Lade alle Bereiche als eine einzige ZIP-Datei herunter, mit einem Ordner pro Bereich.',
  'data.exportAllSpacesButton': 'Alle Bereiche exportieren',
  'data.savedToDownloads': '{{fileName}} in Downloads gespeichert',
  'data.snapshotTitle': 'Sicherung',
  'data.snapshotLabel': 'Täglicher Schnappschuss',
  'data.snapshotDesc':
    'Agaric speichert jeden Tag eine Kopie deiner Notizen; beim Wiederherstellen tritt sie an deren Stelle.',
  'data.snapshotLast': 'Letzter Schnappschuss: {{time}}',
  'data.snapshotNone':
    'Noch kein Schnappschuss. Der erste wird kurz nach dem Start von Agaric erstellt.',
  'data.snapshotUnreadable':
    'Der Zeitpunkt des letzten Schnappschusses konnte nicht gelesen werden.',
  'data.snapshotOpenFolder': 'Ordner öffnen',
  'data.snapshotOpenFolderFailed': 'Der Datenordner konnte nicht geöffnet werden',
  'data.snapshotRestoreButton': 'Wiederherstellen…',
  'data.snapshotRestoreTitle': 'Einen täglichen Schnappschuss wiederherstellen?',
  'data.snapshotRestoreDesc':
    'Agaric startet neu, mit deinen Notizen in dem Stand, in dem der Schnappschuss aufgenommen wurde. Änderungen und Anhänge seitdem kommen nur von einem gekoppelten Gerät zurück, das sie hat, bei dessen nächster Synchronisierung. Deine jetzigen Notizen und die seit dem Schnappschuss angehängten Dateien bleiben 30 Tage neben der Datenbank erhalten und werden dann gelöscht.',
  'data.snapshotRestoreSelectLabel': 'Schnappschuss',
  'data.snapshotRestoreConfirm': 'Wiederherstellen und neu starten',
  'data.snapshotRestoreListFailed': 'Die Schnappschüsse konnten nicht aufgelistet werden',
  'data.snapshotRestoreFailed': 'Der Schnappschuss wurde nicht wiederhergestellt: {{reason}}',
  'data.mirrorTitle': 'Markdown-Spiegel',
  'data.mirrorDesc':
    'Hält jede Seite als .md-Datei in einem Ordner deiner Wahl und kann deine Änderungen daran zurücklesen.',
  'data.mirrorFolderLabel': 'Spiegelordner',
  'data.mirrorUnsupported':
    'Nur die Desktop-App hält diesen Ordner; hier geschriebene Notizen gelangen per Synchronisierung hinein.',
  'data.mirrorOff': 'Aus. Kein Ordner gewählt.',
  'data.mirrorChooseButton': 'Ordner wählen…',
  'data.mirrorTurnOffButton': 'Ausschalten',
  'data.mirrorAdoptLabel': 'Einen Notizordner öffnen',
  'data.mirrorAdoptDesc':
    'Importiert einen Obsidian-Vault oder einen Ordner mit Markdown-Dateien in einen neuen Bereich und lässt den Ordner, wo er ist.',
  'data.mirrorAdoptInfo':
    'Der Ordner wird zum Spiegelordner des neuen Bereichs, und keine Datei wird umgeschrieben oder verschoben. Ein Logseq-Graph wird stattdessen importiert, wie Evernote- und Org-Dateien.',
  'data.mirrorAdoptButton': 'Einen Notizordner öffnen…',
  'data.mirrorAdoptImporting': 'Importiere {{current}} von {{total}}…',
  'data.mirrorAdoptCancel': 'Abbrechen',
  'data.mirrorAdoptLogseq':
    'Dieser Ordner ist ein Logseq-Graph. Logseq-Graphen werden importiert, nicht an Ort und Stelle geöffnet: Nutze oben Importieren.',
  'data.mirrorAdoptFailed': 'Der Ordner wurde nicht geöffnet: {{reason}}',
  'data.mirrorAdoptTitle': '„{{name}}“ so lassen, wie er ist?',
  'data.mirrorAdoptDescription':
    'Seine Notizen sind im neuen Bereich „{{name}}“. Agaric lässt deine Dateien in Ruhe, bis du hier eine Notiz änderst. Dann schreibt es die geänderten Zeilen dieser Notiz neu.',
  'data.mirrorAdoptPages':
    'Wenn du hier eine Seite umbenennst oder löschst, geschieht mit ihrer Datei dasselbe.',
  'data.mirrorAdoptPagesInfoLabel': 'Mehr über umbenannte und gelöschte Seiten',
  'data.mirrorAdoptPagesInfo':
    'Die Datei einer umbenannten Seite wird in ihrem Ordner umbenannt und nur verschoben, wenn sich der Teil vor dem letzten / des Titels ändert. Auch die Links auf sie in deinen anderen Notizen ändern sich. Die Datei einer gelöschten Seite kommt in den Papierkorb des Systems.',
  'data.mirrorAdoptConfirm': 'An Ort und Stelle behalten',
  'data.mirrorAdoptDecline': 'Nicht jetzt',
  'data.mirrorAdoptChangesHeading_one':
    '{{count}} Datei hat Zeilen, die Agaric anders schreiben würde',
  'data.mirrorAdoptChangesHeading_other':
    '{{count}} Dateien haben Zeilen, die Agaric anders schreiben würde',
  'data.mirrorAdoptNoChanges': 'Agaric liest jede Notiz so, wie sie geschrieben ist.',
  'data.mirrorAdoptLeftAloneHeading_one':
    '{{count}} Datei bleibt unberührt: keine Notiz, die Agaric importiert hat, oder kein UTF-8',
  'data.mirrorAdoptLeftAloneHeading_other':
    '{{count}} Dateien bleiben unberührt: keine Notizen, die Agaric importiert hat, oder kein UTF-8',
  'data.mirrorAdopted': 'Agaric hält „{{name}}“ mit seinem Bereich auf dem gleichen Stand.',
  'data.mirrorFailed': 'Der Spiegelordner wurde nicht geändert: {{reason}}',
  'data.mirrorPaused': 'Pausiert: {{reason}}',
  'data.mirrorPausedByFolderMissing': 'Der Ordner {{folder}} fehlt',
  'data.mirrorPausedByOtherDevice':
    'Die Markierungsdatei .agaric-mirror im Ordner nennt ein anderes Gerät: Zwei Geräte können nicht in denselben Ordner spiegeln, wähle also für dieses Gerät einen leeren Ordner',
  'data.mirrorPausedByMarkerMissing':
    'Im Ordner fehlt die Markierungsdatei .agaric-mirror, er ist also vielleicht nicht mehr der Spiegel dieses Geräts: Lege die Datei zurück, wenn sie versehentlich gelöscht wurde, oder wähle einen leeren Ordner',
  'data.mirrorPausedByMarkerUnreadable':
    'Die Markierungsdatei des Ordners kann nicht gelesen werden: {{error}}',
  'data.mirrorPausedByEmptied':
    'Der Ordner {{folder}} ist leer; wähle ihn erneut, um jede Seite dorthin zu schreiben',
  'data.mirrorPausedByEmptiedAdopted':
    'Der Ordner {{folder}} ist leer; lege seine Dateien zurück oder schalte den Spiegel aus',
  'data.mirrorPausedByRestored':
    'Ein täglicher Schnappschuss wurde wiederhergestellt, und Dateien im Ordner können neuer sein als die Notizen; synchronisiere mit deinen gekoppelten Geräten und wähle dann den Ordner erneut, um fortzufahren. Das Zurücklesen von Änderungen wurde ausgeschaltet',
  'data.mirrorPausedByRestoredAdopted':
    'Ein täglicher Schnappschuss wurde wiederhergestellt, und Dateien im Ordner können neuer sein als die Notizen; synchronisiere mit deinen gekoppelten Geräten, schalte dann den Spiegel aus, was jede Datei lässt, wie sie ist, und öffne den Notizordner erneut, was ihn in einen neuen Bereich importiert',
  'data.mirrorPausedByBehind':
    'Die Notizen sind älter als der Ordner, wie nach der Wiederherstellung einer Sicherung oder einem Neuanfang; wähle den Ordner erneut, um die Seiten dorthin zu schreiben, was keine Datei entfernt oder überschreibt, oder wähle einen anderen Ordner',
  'data.mirrorPausedByBehindAdopted':
    'Die Notizen sind älter als der Ordner, wie nach der Wiederherstellung einer Sicherung oder einem Neuanfang; schalte den Spiegel aus, was jede Datei lässt, wie sie ist, und öffne den Notizordner erneut, was ihn in einen neuen Bereich importiert',
  'data.mirrorPausedByNotStarted': 'Der Spiegel konnte nicht starten: {{error}}',
  'data.mirrorPausedFolderMissing': 'Der Markdown-Spiegel ist pausiert: Sein Ordner fehlt',
  'data.mirrorPausedNotice': 'Der Markdown-Spiegel ist pausiert',
  'data.mirrorDivergedHeading': 'Außerhalb von Agaric geändert; noch nicht eingelesen',
  'data.mirrorDivergedNone': 'Keine Datei wurde außerhalb von Agaric geändert.',
  'data.mirrorFailedHeading': 'Konnte nicht geschrieben oder gelesen werden',
  'data.mirrorIngestedWarnings_one': '{{path}} wurde mit einer Warnung eingelesen: {{first}}',
  'data.mirrorIngestedWarnings_other':
    '{{path}} wurde mit {{count}} Warnungen eingelesen: {{first}}',
  'data.mirrorIngestedWarningsFiles_one': '{{count}} Datei wurde mit Warnungen eingelesen',
  'data.mirrorIngestedWarningsFiles_other': '{{count}} Dateien wurden mit Warnungen eingelesen',
  'data.mirrorFailedItem': '{{path}}: {{message}}',
  'data.mirrorFailedByNoAccess': 'Agaric darf sie nicht lesen oder schreiben',
  'data.mirrorFailedByDiskFull': 'Der Datenträger ist voll',
  'data.mirrorFailedByDisk': 'Sie konnte nicht gelesen oder geschrieben werden: {{error}}',
  'data.mirrorFailedByNotUtf8': 'Sie ist kein UTF-8-Text; speichere sie als UTF-8',
  'data.mirrorFailedByEmpty': 'Sie ist leer, deshalb behält ihre Seite ihre Blöcke',
  'data.mirrorFailedByTitleTaken': 'Der Bereich hat bereits eine Seite mit dem Titel „{{title}}“',
  'data.mirrorFailedByOutsideSpaces': 'Dateien werden nur im Ordner eines Bereichs gelesen',
  'data.mirrorFailedByMovedOutsideSpaces':
    'Sie wurde aus den Ordnern der Bereiche verschoben; verschiebe sie zurück in einen davon',
  'data.mirrorFailedBySpaceNotMirrored':
    'Sie wurde in einen Bereich verschoben, der nicht gespiegelt wird',
  'data.mirrorFailedByLosesProperties':
    'Dieser Bereich definiert ihre Eigenschaften anders, das Verschieben würde also Werte entfernen; verschiebe die Seite in Agaric',
  'data.mirrorReadBackTrashed':
    '{{path}} wurde aus dem Spiegelordner gelöscht, daher ist die zugehörige Seite in den Papierkorb gewandert',
  'data.mirrorReadBackRenamed':
    '{{path}} wurde im Spiegelordner umbenannt oder verschoben, die zugehörige Seite ebenso',
  'data.mirrorReadBackCreated':
    '{{path}} wurde dem Spiegelordner hinzugefügt und ist jetzt eine Seite',
  'data.mirrorReadBackSeveral': 'Aus Änderungen im Spiegelordner: {{changes}}',
  'data.mirrorReadBackTrashedCount_one': '{{count}} Seite in den Papierkorb verschoben',
  'data.mirrorReadBackTrashedCount_other': '{{count}} Seiten in den Papierkorb verschoben',
  'data.mirrorReadBackRenamedCount_one': '{{count}} Seite umbenannt oder verschoben',
  'data.mirrorReadBackRenamedCount_other': '{{count}} Seiten umbenannt oder verschoben',
  'data.mirrorReadBackCreatedCount_one': '{{count}} neue Seite',
  'data.mirrorReadBackCreatedCount_other': '{{count}} neue Seiten',
  'data.mirrorReadBackLabel': 'Änderungen zurücklesen',
  'data.mirrorReadBackDesc':
    'Was du im Ordner änderst, hinzufügst, umbenennst oder löschst, ändert sich auch in Agaric.',
  'data.mirrorReadBackInfo':
    'Im Verlauf einer Seite lässt sich eine eingelesene Änderung zurücknehmen. Eine gelöschte Datei schickt ihre Seite in den Papierkorb, der sie nach 90 Tagen endgültig löscht. Ist dies aus, schreibt Agaric die Dateien weiterhin und überschreibt nie eine Datei, die anderswo geändert wurde.',
  'data.mirrorReadBackFailed': 'Die Einstellung zum Zurücklesen wurde nicht geändert: {{reason}}',
  'data.mirrorSpacesHeading': 'Gespiegelte Bereiche',
  'data.mirrorSpaceFailed':
    'Die Auswahl der gespiegelten Bereiche wurde nicht geändert: {{reason}}',
  'data.mirrorCopyFilesLabel': 'Anhänge in den Ordner kopieren',
  'data.mirrorCopyFilesDesc':
    'Kopiert die Bilder und Dateien, die deine Seiten verlinken, in einen assets-Ordner daneben.',
  'data.mirrorCopyFilesFailed':
    'Die Einstellung zum Kopieren von Anhängen wurde nicht geändert: {{reason}}',
  'data.mirrorAskMassChangeLabel': 'Vor dem Einlesen vieler Änderungen fragen',
  'data.mirrorAskMassChangeDesc':
    'Wenn sich viele Dateien auf einmal ändern oder verschwinden, fragt Agaric vor dem Einlesen.',
  'data.mirrorAskMassChangeInfo':
    'Das schützt deine Notizen, wenn ein Ordner versehentlich gelöscht wird. Schalte es aus, wenn du oft absichtlich viele Dateien änderst, zum Beispiel beim Umbenennen einer Notiz, auf die viele andere verlinken.',
  'data.mirrorAskMassChangeFailed':
    'Die Einstellung zum Fragen vor dem Einlesen vieler Änderungen wurde nicht geändert: {{reason}}',
  'data.mirrorReadMassChangeDesc':
    'Viele Dateien eines Bereichs wurden außerhalb von Agaric auf einmal geändert oder sind verschwunden, deshalb fragt Agaric vor dem Einlesen. Beim Einlesen wird jede aufgeführte Änderung übernommen, und eine Seite, deren Datei gelöscht wurde, wandert in den Papierkorb.',
  'data.mirrorMassChangeTurnOff':
    'Wenn du absichtlich viele Dateien auf einmal änderst, zum Beispiel beim Umbenennen einer Notiz, auf die viele andere verlinken, kannst du das Fragen abschalten.',
  'data.mirrorMassChangeShowSetting': 'Einstellung anzeigen',
  'data.mirrorMassChangeReview': 'Prüfen…',
  'data.mirrorHeld':
    'Viele Dateien in {{spaces}} wurden außerhalb von Agaric auf einmal geändert oder sind verschwunden, deshalb wird nichts zurückgelesen, bis du sie geprüft hast',
  'data.mirrorReadPendingTitle': 'Geänderte Dateien einlesen?',
  'data.mirrorReadPendingDesc_one':
    'Diese Datei wurde außerhalb von Agaric geändert und noch nicht eingelesen. Wird das Zurücklesen eingeschaltet, wird sie eingelesen.',
  'data.mirrorReadPendingDesc_other':
    'Diese {{count}} Dateien wurden außerhalb von Agaric geändert und noch nicht eingelesen. Wird das Zurücklesen eingeschaltet, werden sie eingelesen.',
  'data.mirrorPendingEdited': 'Bearbeitet: werden in ihre Seiten eingelesen',
  'data.mirrorPendingNew':
    'Neu: jede wird eine Seite oder ist der neue Ort einer verschobenen Datei',
  'data.mirrorPendingGone':
    'Verschwunden: ihre Seiten wandern in den Papierkorb, außer die Datei wurde verschoben',
  'data.mirrorReadPendingConfirm': 'Einlesen',
  'data.mirrorReadPendingCancel': 'Ausgeschaltet lassen',
  'data.exportAllSpacesNoSpaces': 'Keine Bereiche zum Exportieren',
}
