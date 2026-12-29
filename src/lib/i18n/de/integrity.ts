/**
 * i18n namespace: integrity — German (`de`).
 *
 * Mirrors `src/lib/i18n/integrity.ts` key for key, in the same order.
 */

export const integrity: Record<string, string> = {
  'integrity.title': 'Integritätsprüfung',
  'integrity.description':
    'Prüft, ob Zählungen, Links, Tags und die Agenda zu deinen Notizen passen, ohne sie zu ändern.',
  'integrity.runButton': 'Prüfung starten',
  'integrity.resultLabel': 'Ergebnis der Integritätsprüfung',
  'integrity.runFailed': 'Integritätsprüfung fehlgeschlagen',
  'integrity.cleanTitle': 'Alles ist in Ordnung',
  'integrity.cleanDetail_one': '{{count}} Block geprüft.',
  'integrity.cleanDetail_other': '{{count}} Blöcke geprüft.',
  'integrity.divergedSummary_one':
    '{{count}} Zeile stimmt nicht mit einer frischen Neuerstellung überein ({{blocks}} Blöcke geprüft, {{date}}).',
  'integrity.divergedSummary_other':
    '{{count}} Zeilen stimmen nicht mit einer frischen Neuerstellung überein ({{blocks}} Blöcke geprüft, {{date}}).',
  'integrity.artefactLine_one': '{{count}} abweichende Zeile in {{artefact}}',
  'integrity.artefactLine_other': '{{count}} abweichende Zeilen in {{artefact}}',
  'integrity.sampleKeys': 'Beispiele: {{keys}}',
  'integrity.copyButton': 'Für einen Fehlerbericht kopieren',
  'integrity.copyGroupButton': 'Diese Zeilen kopieren',
  'integrity.copied': 'Integritätsbericht kopiert',
  'integrity.copyFailed': 'Der Integritätsbericht konnte nicht kopiert werden',
  'integrity.reportTitle_one': 'Integritätsprüfung: {{count}} Abweichung',
  'integrity.reportTitle_other': 'Integritätsprüfung: {{count}} Abweichungen',
  'integrity.summaryRebuildableOneTable_one':
    '{{count}} Zeile in {{table}} ist veraltet (neu erstellbar).',
  'integrity.summaryRebuildableOneTable_other':
    '{{count}} Zeilen in {{table}} sind veraltet (neu erstellbar).',
  'integrity.summaryRebuildable_one':
    '{{count}} Zeile in {{tables}} Caches ist veraltet (neu erstellbar).',
  'integrity.summaryRebuildable_other':
    '{{count}} Zeilen in {{tables}} Caches sind veraltet (neu erstellbar).',
  'integrity.summaryEngine_one': '{{count}} Zeile weicht von der Sync-Engine ab.',
  'integrity.summaryEngine_other': '{{count}} Zeilen weichen von der Sync-Engine ab.',
  'integrity.summaryScanned_one': '{{count}} Block am {{date}} geprüft.',
  'integrity.summaryScanned_other': '{{count}} Blöcke am {{date}} geprüft.',
  'integrity.groupRebuildableTitle': 'Veraltete Caches (neu erstellbar)',
  'integrity.groupRebuildableDetail':
    'Diese Tabellen sind Kopien, die die App aus deinen Notizen erstellt, und sie sind in Rückstand geraten, meist nachdem ein Update geändert hat, wie sie erstellt werden. Sie aus deinen Notizen neu zu erstellen ist sicher, und es geht nichts verloren.',
  'integrity.groupRebuildableAction':
    'Kopiere zuerst den Bericht, wenn du das Problem melden möchtest, und starte dann die Neuerstellung.',
  'integrity.groupEngineTitle': 'Abweichungen von der Sync-Engine',
  'integrity.groupEngineDetail':
    'Deine Notizdatenbank und die Sync-Engine enthalten unterschiedliche Versionen dieser Zeilen. Eine Neuerstellung behebt das nicht, und eine Synchronisierung kann jede der beiden Versionen verbreiten.',
  'integrity.groupEngineAction':
    'Kopiere den Bericht und melde einen Fehler, bevor du erneut synchronisierst.',
  'integrity.summaryRecords_one':
    '{{count}} Eintrag zu deinen Anhangsdateien oder Bereichen stimmt nicht mit deinen Notizen überein (eine Neuerstellung behebt das nicht).',
  'integrity.summaryRecords_other':
    '{{count}} Einträge zu deinen Anhangsdateien oder Bereichen stimmen nicht mit deinen Notizen überein (eine Neuerstellung behebt das nicht).',
  'integrity.groupRecordsTitle': 'Einträge, die eine Neuerstellung nicht neu schreibt',
  'integrity.groupRecordsDetail':
    'Die App schreibt ihr Verzeichnis der Anhangsdateien und ihre Liste der Bereiche während der Arbeit, statt sie aus deinen Notizen zu erstellen, und diese Zeilen stimmen nicht mehr mit deinen Notizen überein. Eine Neuerstellung der Caches schreibt sie nicht neu.',
  'integrity.groupRecordsAction': 'Kopiere den Bericht und melde einen Fehler.',
  'integrity.summaryIds_one':
    '{{count}} Block hat eine ID in nicht standardmäßiger Form (Sammelaktionen im Papierkorb überspringen ihn).',
  'integrity.summaryIds_other':
    '{{count}} Blöcke haben IDs in nicht standardmäßiger Form (Sammelaktionen im Papierkorb überspringen sie).',
  'integrity.groupIdsTitle': 'Blöcke mit IDs in nicht standardmäßiger Form',
  'integrity.groupIdsDetail':
    'Diese Blöcke wurden unter einer ID gespeichert, die anders geschrieben ist als in der Standardform, vermutlich von einer älteren Version. Sammelaktionen im Papierkorb wie "Papierkorb leeren" und "Alle wiederherstellen" überspringen sie. Eine Neuerstellung ändert keine IDs.',
  'integrity.groupIdsAction':
    'Kopiere den Bericht und melde einen Fehler, damit über die Reparatur entschieden werden kann.',
  'integrity.problem.idForm': 'IDs in nicht standardmäßiger Form',
  'integrity.table.search': 'Suchindex',
  'integrity.table.pages': 'Seitenliste',
  'integrity.table.pageLinks': 'Links zwischen Seiten',
  'integrity.table.blockLinks': 'Links zwischen Blöcken',
  'integrity.table.unresolvedLinks': 'Links, die auf ihr Ziel warten',
  'integrity.table.inlineTags': 'Inline-Tags',
  'integrity.table.inheritedTags': 'Geerbte Tags',
  'integrity.table.tags': 'Tag-Liste',
  'integrity.table.agenda': 'Agenda',
  'integrity.table.projectedAgenda': 'Wiederkehrende Aufgaben in der Agenda',
  'integrity.table.attachmentFiles': 'Anhangsdateien',
  'integrity.table.blockPlacement': 'Seite und Bereich jedes Blocks',
  'integrity.table.spaces': 'Bereichsliste',
  'integrity.table.blocks': 'Blöcke',
  'integrity.table.attachments': 'Anhänge',
  'integrity.table.blockTags': 'Tags an Blöcken',
  'integrity.table.pageAliases': 'Seitenaliasse',
  'integrity.table.properties': 'Eigenschaften',
  'integrity.table.propertyDefinitions': 'Eigenschaftsdefinitionen',
  'integrity.tableInline.search': 'dem Suchindex',
  'integrity.tableInline.pages': 'der Seitenliste',
  'integrity.tableInline.pageLinks': 'den Links zwischen Seiten',
  'integrity.tableInline.blockLinks': 'den Links zwischen Blöcken',
  'integrity.tableInline.unresolvedLinks': 'den Links mit noch fehlendem Ziel',
  'integrity.tableInline.inlineTags': 'den Inline-Tags',
  'integrity.tableInline.inheritedTags': 'den geerbten Tags',
  'integrity.tableInline.tags': 'der Tag-Liste',
  'integrity.tableInline.agenda': 'der Agenda',
  'integrity.tableInline.projectedAgenda': 'den wiederkehrenden Aufgaben in der Agenda',
  'integrity.tableInline.attachmentFiles': 'den Anhangsdateien',
  'integrity.tableInline.blockPlacement': 'der Zuordnung der Blöcke zu Seite und Bereich',
  'integrity.tableInline.spaces': 'der Bereichsliste',
  'integrity.problem.olderStrip': 'mit einer älteren Regel indizierter Text',
  'integrity.problem.duplicate': 'mehrfach indizierte Blöcke',
  'integrity.problem.rows': 'fehlende oder übrig gebliebene Zeilen',
  'integrity.problem.counts': 'veraltete Zählwerte',
  'integrity.problem.sortKey': 'veraltete Sortierreihenfolge',
  'integrity.problem.values': 'veraltete Werte',
  'integrity.problem.engineRows': 'Zeilen, die nur eine der beiden Quellen enthält',
  'integrity.problem.engineValues': 'Werte, die von der Sync-Engine abweichen',
  'integrity.problem.engineCopies': 'Blöcke, die die Sync-Engine mehrfach enthält',
  'integrity.sampleExpected': 'Erwartet: {{value}}',
  'integrity.sampleActual': 'Gefunden: {{value}}',
  'integrity.sampleIdForm': 'Gefunden: {{found}} (erwartet: {{expected}})',
  'integrity.sampleKeysMore_one': 'Beispiele: {{keys}} und {{count}} weiteres',
  'integrity.sampleKeysMore_other': 'Beispiele: {{keys}} und {{count}} weitere',
  'integrity.rebuildButton': 'Caches neu erstellen',
  'integrity.rebuilt': 'Caches neu erstellt',
  'integrity.rebuildFailed': 'Die Caches konnten nicht neu erstellt werden',
}
