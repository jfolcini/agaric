/**
 * i18n namespace: integrity
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const integrity: Record<string, string> = {
  // Translators: Settings › App health, "Integrity check" card (checks that the data the app
  // derives from the notes still matches them): title, description, Run button,
  // screen-reader name of the result area, and an error toast.
  // The reconciliation oracle, in Settings › App health. It
  // rebuilds every derived table (page counts, links, tags, the agenda) from
  // your notes and reports the rows that disagree. The sweep reads the whole
  // vault, so it only ever runs when the user presses Run.
  'integrity.title': 'Integrity check',
  'integrity.description':
    'Checks that counts, links, tags and the agenda match your notes, without changing them.',
  'integrity.runButton': 'Run check',
  'integrity.resultLabel': 'Integrity check result',
  'integrity.runFailed': 'Integrity check failed',

  // Translators: integrity check result when nothing differs; {{count}} = blocks checked,
  // {{date}} = a date written 2026-06-17.
  'integrity.cleanTitle': 'Everything is in order',
  'integrity.cleanDetail_one': 'Checked {{count}} block.',
  'integrity.cleanDetail_other': 'Checked {{count}} blocks.',

  // Translators: integrity check summary when rows differ; {{count}} = rows, {{blocks}} = blocks
  // checked, {{date}} = a date written 2026-06-17.
  'integrity.divergedSummary_one':
    '{{count}} row does not match a fresh rebuild ({{blocks}} blocks checked, {{date}}).',
  'integrity.divergedSummary_other':
    '{{count}} rows do not match a fresh rebuild ({{blocks}} blocks checked, {{date}}).',

  // Translators: technical lines (monospace) under each integrity problem; {{artefact}} = an
  // internal table.column name shown as is, {{count}} = rows, {{keys}} = example ids (a, b, c).
  'integrity.artefactLine_one': '{{count}} row diverged in {{artefact}}',
  'integrity.artefactLine_other': '{{count}} rows diverged in {{artefact}}',
  'integrity.sampleKeys': 'Examples: {{keys}}',

  // Translators: integrity check result: button that copies the report for a bug report, its
  // toasts, and the bug report's prefilled message ({{count}} = number of differences found).
  'integrity.copyButton': 'Copy for a bug report',
  'integrity.copyGroupButton': 'Copy these rows',
  'integrity.copied': 'Integrity report copied',
  'integrity.copyFailed': 'Could not copy the integrity report',
  'integrity.reportTitle_one': 'Integrity check: {{count}} divergence',
  'integrity.reportTitle_other': 'Integrity check: {{count}} divergences',

  // Translators: parts of the integrity check summary line, joined with a space.
  // {{count}} = rows (blocks checked, in the last part); {{table}} = a lowercase table name from
  // integrity.tableInline.*; {{tables}} = a number of tables; {{date}} = a date written 2026-06-17.
  // The report in plain words. A divergence outside `engine.*` is a
  // cache the app derives from your notes and can rebuild; an `engine.*` one
  // is the database disagreeing with the sync engine, which no rebuild fixes.
  'integrity.summaryRebuildableOneTable_one':
    '{{count}} row in {{table}} is out of date (rebuildable).',
  'integrity.summaryRebuildableOneTable_other':
    '{{count}} rows in {{table}} are out of date (rebuildable).',
  'integrity.summaryRebuildable_one':
    '{{count}} row in {{tables}} caches is out of date (rebuildable).',
  'integrity.summaryRebuildable_other':
    '{{count}} rows in {{tables}} caches are out of date (rebuildable).',
  'integrity.summaryEngine_one': '{{count}} row disagrees with the sync engine.',
  'integrity.summaryEngine_other': '{{count}} rows disagree with the sync engine.',
  'integrity.summaryScanned_one': '{{count}} block checked on {{date}}.',
  'integrity.summaryScanned_other': '{{count}} blocks checked on {{date}}.',

  // Translators: integrity check: one section per kind of problem, each a heading, an explanation
  // and what to do. The sync engine is the part of the app that merges changes between devices.
  'integrity.groupRebuildableTitle': 'Out-of-date caches (rebuildable)',
  'integrity.groupRebuildableDetail':
    'These tables are copies the app builds from your notes, and they fell behind, usually after an update changed how they are built. Rebuilding them from your notes is safe and loses nothing.',
  'integrity.groupRebuildableAction':
    'Copy the report first if you want to report it, then rebuild.',
  'integrity.groupEngineTitle': 'Disagreements with the sync engine',
  'integrity.groupEngineDetail':
    'Your notes database and the sync engine hold different versions of these rows. A rebuild does not fix this, and syncing can spread either version.',
  'integrity.groupEngineAction': 'Copy the report and file a bug before you sync again.',

  // Translators: integrity check: summary part ({{count}} = rows) and section for the app's
  // records of attachment files and of spaces, which "Rebuild caches" does not rewrite.
  'integrity.summaryRecords_one':
    '{{count}} record of your attachment files or spaces does not match your notes (a rebuild does not fix it).',
  'integrity.summaryRecords_other':
    '{{count}} records of your attachment files or spaces do not match your notes (a rebuild does not fix them).',
  'integrity.groupRecordsTitle': 'Records a rebuild does not rewrite',
  'integrity.groupRecordsDetail':
    'The app writes its record of attachment files and its list of spaces as you work, instead of building them from your notes, and these rows no longer match your notes. Rebuilding the caches does not rewrite them.',
  'integrity.groupRecordsAction': 'Copy the report and file a bug.',

  // Translators: integrity check: summary part ({{count}} = blocks) and section for blocks whose
  // internal id is written in a non-standard form. "Empty Trash", "Restore all" = Trash buttons.
  'integrity.summaryIds_one':
    '{{count}} block has an id in a non-standard form (bulk Trash actions skip it).',
  'integrity.summaryIds_other':
    '{{count}} blocks have ids in a non-standard form (bulk Trash actions skip them).',
  'integrity.groupIdsTitle': 'Blocks with ids in a non-standard form',
  'integrity.groupIdsDetail':
    'These blocks were stored under an id written differently from the standard form, likely by an older version. Bulk Trash actions such as Empty Trash and Restore all skip them. A rebuild does not change ids.',
  'integrity.groupIdsAction': 'Copy the report and file a bug so the repair can be decided.',

  // Translators: integrity problem name, shown after a table name and ": " (so lowercase).
  'integrity.problem.idForm': 'ids in a non-standard form',

  // Translators: names of the app's internal data tables, shown in the integrity check before ": "
  // and the problem name.
  'integrity.table.search': 'Search index',
  'integrity.table.pages': 'Pages list',
  'integrity.table.pageLinks': 'Links between pages',
  'integrity.table.blockLinks': 'Links between blocks',
  'integrity.table.unresolvedLinks': 'Links waiting for their target',
  'integrity.table.inlineTags': 'Inline tags',
  'integrity.table.inheritedTags': 'Inherited tags',
  'integrity.table.tags': 'Tags list',
  'integrity.table.agenda': 'Agenda',
  'integrity.table.projectedAgenda': 'Repeating tasks in the agenda',
  'integrity.table.attachmentFiles': 'Attachment files',
  'integrity.table.blockPlacement': 'Page and space of each block',
  'integrity.table.spaces': 'Spaces list',
  'integrity.table.blocks': 'Blocks',
  'integrity.table.attachments': 'Attachments',
  'integrity.table.blockTags': 'Tags on blocks',
  'integrity.table.pageAliases': 'Page aliases',
  'integrity.table.properties': 'Properties',
  'integrity.table.propertyDefinitions': 'Property definitions',

  // Translators: the same table names, inserted as {{table}} mid-sentence in
  // integrity.summaryRebuildableOneTable ("… rows in {{table}} are out of date"), so lowercase.
  'integrity.tableInline.search': 'the search index',
  'integrity.tableInline.pages': 'the pages list',
  'integrity.tableInline.pageLinks': 'the links between pages',
  'integrity.tableInline.blockLinks': 'the links between blocks',
  'integrity.tableInline.unresolvedLinks': 'the links waiting for their target',
  'integrity.tableInline.inlineTags': 'the inline tags',
  'integrity.tableInline.inheritedTags': 'the inherited tags',
  'integrity.tableInline.tags': 'the tags list',
  'integrity.tableInline.agenda': 'the agenda',
  'integrity.tableInline.projectedAgenda': 'the repeating tasks in the agenda',
  'integrity.tableInline.attachmentFiles': 'the attachment files',
  'integrity.tableInline.blockPlacement': 'the page and space of each block',
  'integrity.tableInline.spaces': 'the spaces list',

  // Translators: integrity problem names, shown after a table name and ": " (so lowercase).
  'integrity.problem.olderStrip': 'text indexed with an older rule',
  'integrity.problem.duplicate': 'blocks indexed more than once',
  'integrity.problem.rows': 'rows missing or left behind',
  'integrity.problem.counts': 'counts out of date',
  'integrity.problem.sortKey': 'sort order out of date',
  'integrity.problem.values': 'values out of date',
  'integrity.problem.engineRows': 'rows only one side holds',
  'integrity.problem.engineValues': 'values that differ from the sync engine',
  'integrity.problem.engineCopies': 'blocks the sync engine holds more than once',

  // Translators: example values (monospace) under an integrity problem; {{value}} = the expected /
  // found value; {{found}} / {{expected}} = an id as stored / in standard form; {{keys}} = example
  // ids, {{count}} = how many more.
  'integrity.sampleExpected': 'Expected: {{value}}',
  'integrity.sampleActual': 'Found: {{value}}',
  'integrity.sampleIdForm': 'Found: {{found}} (expected {{expected}})',
  'integrity.sampleKeysMore_one': 'Examples: {{keys}} and {{count}} more',
  'integrity.sampleKeysMore_other': 'Examples: {{keys}} and {{count}} more',

  // Translators: integrity check: button that rebuilds the out-of-date caches, and its toasts.
  'integrity.rebuildButton': 'Rebuild caches',
  'integrity.rebuilt': 'Caches rebuilt',
  'integrity.rebuildFailed': 'Could not rebuild the caches',
}
