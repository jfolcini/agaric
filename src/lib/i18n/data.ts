/**
 * i18n namespace: data
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const data: Record<string, string> = {
  // Translators: Settings › Data, Import card: title and description.
  'data.importTitle': 'Import',
  'data.importDesc':
    'Import Markdown, text and Org files, Logseq graphs, Obsidian vaults, Notion exports, and Evernote and Joplin notes as pages.',

  // Translators: Settings › Data, Import card: one button per source, also the screen-reader label
  // of its file picker. Keep product names (Obsidian, Evernote, Joplin) and file extensions.
  'data.importButton': 'Choose files',
  // Second affordance: a folder pick so a whole folder/vault can be
  // imported (folder hierarchy → page namespace).
  'data.importFolderButton': 'Import folder',
  // Dedicated, discoverable Obsidian-vault affordance. Drives the
  // SAME folder pick + import pipeline as `importFolderButton`
  // (wikilinks, tags, embeds, frontmatter, folders, and `^block-id` anchors
  // all resolve on import); the separate, explicitly-named
  // button makes Obsidian support discoverable rather than hidden behind the
  // generic "Import folder" label.
  'data.importObsidianButton': 'Import Obsidian vault',
  // Third affordance: import Evernote `.enex` exports. Each note in
  // the file becomes its own page (ENML → Markdown, frontend-only).
  'data.importEnexButton': 'Import Evernote (.enex)',
  // Translators: error toast; {{name}} = the picked file's name.
  // A `.enex` file whose XML could not be parsed.
  'data.importEnexParseFailed': 'Could not read {{name}}: not a valid Evernote export.',
  // Fourth affordance: import Joplin `.jex` archives. Each note
  // in the archive becomes its own page (Markdown, frontend-only).
  'data.importJexButton': 'Import Joplin (.jex)',
  // Translators: error toast; {{name}} = the picked file's name.
  // A `.jex` archive whose tar could not be read / had no notes.
  'data.importJexParseFailed': 'Could not read {{name}}: not a valid Joplin export.',

  // Translators: warnings listed in the import result panel; {{count}} = number of links, items,
  // files, queries or tables concerned.
  // Evernote note links whose text names no note of their file.
  'data.importEnexNoteLinks_one':
    '{{count}} Evernote note link stays an Evernote link: its text names no note in its file.',
  'data.importEnexNoteLinks_other':
    '{{count}} Evernote note links stay Evernote links: their text names no note in their file.',
  // Items skipped during a `.jex` import (encrypted or
  // unreadable metadata), surfaced as a soft warning in the result panel.
  'data.importJexSkipped_one': 'Skipped {{count}} unreadable or encrypted item.',
  'data.importJexSkipped_other': 'Skipped {{count}} unreadable or encrypted items.',
  // A folder pick's file that is neither a note nor an image or PDF a note may
  // embed.
  'data.importFolderSkipped_one': 'Skipped {{count}} file that is not a note, an image or a PDF.',
  'data.importFolderSkipped_other': 'Skipped {{count}} files that are not notes, images or PDFs.',
  // Translators: warnings in the import's result; {{count}} = the .zip files in the picked folder.
  'data.importZipSkipped_one':
    'This folder holds a .zip file, which was not read. Unzip it, then choose the folder inside.',
  'data.importZipSkipped_other':
    'This folder holds {{count}} .zip files, which were not read. Unzip them, then choose the folder inside.',
  // A Logseq `{{query}}` with no query-block equivalent stays as a code block.
  'data.importLogseqQueriesKept_one':
    '{{count}} Logseq query has no equivalent here and was kept as a code block to rebuild.',
  'data.importLogseqQueriesKept_other':
    '{{count}} Logseq queries have no equivalent here and were kept as code blocks to rebuild.',
  // A Notion export's database table; its rows are pages of the export too.
  'data.importNotionDatabases_one':
    'Skipped {{count}} Notion database table (.csv); its rows import as pages.',
  'data.importNotionDatabases_other':
    'Skipped {{count}} Notion database tables (.csv); their rows import as pages.',

  // Translators: Settings › Data, Import card: button that imports a bibliography (list of cited
  // references); keep ".bib/.json".
  // Fifth affordance: import a BibTeX (`.bib`) or CSL-JSON
  // (`.json`) bibliography. One reference page per entry.
  'data.importBibliographyButton': 'Import bibliography (.bib/.json)',

  // Translators: Settings › Data, Import card: label at the start of each row, naming the kind of
  // source the row's button imports.
  'data.importFilesLabel': 'Markdown, text or Org files',
  'data.importFolderLabel': 'Folder (Logseq graph, Notion export, or any Markdown folder)',
  'data.importObsidianLabel': 'Obsidian vault',
  'data.importEnexLabel': 'Evernote',
  'data.importJexLabel': 'Joplin',
  'data.importBibliographyLabel': 'Bibliography',

  // Translators: toasts after a bibliography import: success ({{count}} = pages created, one per
  // reference; {{skipped}} = entries skipped) or errors ({{name}} = the file name).
  // Success toast + result-panel summary. `count` drives the plural
  // (pages created); `skipped` is the entries the backend skipped.
  'data.importBibliographyResult_one': 'Imported {{count}} reference page ({{skipped}} skipped)',
  'data.importBibliographyResult_other': 'Imported {{count}} reference pages ({{skipped}} skipped)',
  // Picked a file whose extension maps to no bibliography format.
  'data.importBibliographyUnsupported':
    'Cannot import {{name}}: only .bib and .json bibliography files are supported.',
  // Picked file has no content to import.
  'data.importBibliographyEmpty': 'Cannot import {{name}}: the file is empty.',

  // Translators: button shown while an import runs, and the message after the user stopped it;
  // {{count}} = files imported before it stopped.
  // Cancel a long-running multi-file/vault import between files.
  'data.importCancelButton': 'Cancel',
  // Translators: the same button after a press, while the file being read is finished.
  'data.importStopping': 'Stopping...',
  // Partial result after the user cancels a multi-file import.
  'data.importCancelled_one': 'Import cancelled — {{count}} file imported.',
  'data.importCancelled_other': 'Import cancelled — {{count}} files imported.',

  // Translators: line under the import buttons; {{name}} = the space (set of pages) that receives
  // the imported pages.
  // Show the target space near the controls so the destination
  // is never silent.
  'data.importTargetSpace': 'Importing into: {{name}}',

  // Translators: button on the success toast and in the result panel that opens the imported page.
  // Post-import navigation action (success toast + result panel).
  'data.importViewAction': 'View',

  // Translators: Settings › Data, import in progress: the import button's label while it runs, a
  // hint shown while no space is active yet, and the progress lines below.
  'data.importingMessage': 'Importing...',
  'data.importSpaceNotReady': 'Select a space before importing.',
  // Translators: error toast when a second import is started while one runs.
  'data.importAlreadyRunning':
    'Another import is still running. Wait for it to end, or cancel it first.',
  // Translators: {{index}} = number of the file being imported, {{total}} = number of files,
  // {{name}} = its file name.
  'data.importingProgress': 'Importing file {{index}} of {{total}}: {{name}}',
  // Translators: {{blocks}} = blocks imported so far, {{bytes}} = a size such as "1.2 MB".
  'data.importingProgressDetail': '{{blocks}} blocks · {{bytes}} processed',
  // Translators: {{done}} = blocks done in the current file, {{total}} = its number of blocks.
  'data.importingBlocks': 'Block {{done}} of {{total}}',

  // Translators: success toast after an import; {{blocks}} = blocks created, one of the first two
  // texts, {{count}} = files (or Evernote notes) imported.
  'data.importedBlocks_one': '{{count}} block',
  'data.importedBlocks_other': '{{count}} blocks',
  'data.importedMessage_one': 'Imported {{blocks}} from {{count}} file',
  'data.importedMessage_other': 'Imported {{blocks}} from {{count}} files',
  // Evernote `.enex` aggregate success toast. Each unit is a NOTE (one
  // page per note), so label it "note(s)" rather than the file-worded string.
  'data.importedNotesMessage_one': 'Imported {{blocks}} from {{count}} note',
  'data.importedNotesMessage_other': 'Imported {{blocks}} from {{count}} notes',

  // Translators: Settings › Data, import result panel, summary line of one imported file;
  // {{title}} = its page's title; {{count}} = blocks created.
  'data.importResultSummary_one': 'Imported “{{title}}”: {{count}} block',
  'data.importResultSummary_other': 'Imported “{{title}}”: {{count}} blocks',
  // Translators: appended to the summary after ", " (so lowercase); {{count}} = properties set.
  'data.importResultProperties_one': '{{count}} property',
  'data.importResultProperties_other': '{{count}} properties',
  // Translators: the summary after an import of several files, its two parts joined by ", ":
  // {{count}} = pages imported, then blocks created ("Imported 3 pages, 12 blocks").
  'data.importResultPages_one': 'Imported {{count}} page',
  'data.importResultPages_other': 'Imported {{count}} pages',
  'data.importResultBlocks_one': '{{count}} block',
  'data.importResultBlocks_other': '{{count}} blocks',

  // Translators: import outcome (toasts and result panel): nothing imported, nothing changed, files
  // that failed, warnings; {{count}} = files or warnings, {{name}} = a file name, {{reason}} = the
  // error message.
  // Failure / warning surfacing.
  'data.importNoContent': 'No content was imported.',
  'data.importUpToDate': 'Already up to date',
  'data.importAllFailed_one': 'Failed to import {{count}} file.',
  'data.importAllFailed_other': 'All {{count}} files failed to import.',
  'data.importFailuresHeading_one': '{{count}} file failed to import',
  'data.importFailuresHeading_other': '{{count}} files failed to import',
  'data.importWarningsHeading_one': '{{count}} warning',
  'data.importWarningsHeading_other': '{{count}} warnings',
  'data.importFailedFile': 'Failed to import {{name}}',
  // Surface WHY a file failed (Validation errors carry real
  // text; internal errors are already sanitized backend-side).
  'data.importFailedFileDetail': 'Failed to import {{name}}: {{reason}}',

  // Translators: warning in the import result panel; {{reason}} = the error message.
  'data.importLinkingFailed':
    'The links between the imported notes could not be completed: {{reason}}',

  // Translators: warnings in the import result panel when an Agaric export's settings could not be
  // restored; keep ".agaric/space.json". {{key}} = a property name, {{reason}} = the error message.
  // An export's `.agaric/space.json` restores the space's
  // property definitions and the titles its file names cannot spell.
  'data.importSpaceFileFailed': 'The export’s .agaric/space.json could not be restored: {{reason}}',
  'data.importTimeDropped': '{{name}}: “{{line}}” was read as a day, without its time.',
  'data.importNameKeptAsText':
    '{{name}}: “{{line}}” was kept as text: no property can have that name.',
  'data.importOldEncoding':
    '{{name}} is not UTF-8. It was read as an older Windows text file: check its accented letters.',
  'data.importBrokenLetters': 'Some letters of {{name}} could not be read, and show as \uFFFD.',
  // Translators: why a file was left out of an import, after "attachment '…' was left out: ";
  // {{limit}} = a size, such as "512 MB".
  'data.importNoteFilesTooLarge': 'The files of one note may not be over {{limit}} together.',
  'data.importPropertyDefFailed': 'The property “{{key}}” could not be restored: {{reason}}',
  'data.importTagFailed': 'The tag “{{name}}” could not be restored: {{reason}}',

  // Translators: appended to the import summary after ", " (so lowercase); {{count}} = existing
  // pages the import updated / that were already identical to their file.
  // A file whose title names an existing page merges into it.
  'data.importResultUpdated_one': '{{count}} existing page updated',
  'data.importResultUpdated_other': '{{count}} existing pages updated',
  'data.importResultUpToDate_one': '{{count}} existing page already up to date',
  'data.importResultUpToDate_other': '{{count}} existing pages already up to date',

  // Translators: ConfirmDialog before an import that updates existing pages of the same title;
  // {{count}} = number of such pages.
  'data.importMergeTitle_one': 'Update an existing page?',
  'data.importMergeTitle_other': 'Update {{count}} existing pages?',
  'data.importMergeDescription_one':
    'A file has the title of this page, so the import updates it in place: changed lines update their blocks, new lines add blocks, and lines missing from the file go to the Trash. The page’s history can take the update back.',
  'data.importMergeDescription_other':
    'These files have the titles of existing pages, so the import updates each in place: changed lines update their blocks, new lines add blocks, and lines missing from a file go to the Trash. A page’s history can take its update back.',
  'data.importMergeConfirm': 'Update and import',
  // Translators: line heading each space's list of pages when several spaces are restored;
  // {{name}} = a space name.
  // Which space's pages the question is about, in a restore of several.
  'data.importMergeSpace': 'In the space {{name}}:',

  // Translators: ConfirmDialog when the picked folder is an "Export all spaces" backup, which
  // restores every space; {{count}} = number of spaces. List rows: {{name}} = a space name.
  // A folder pick of an unzipped Export all spaces ZIP restores each space.
  'data.importVaultTitle_one': 'Restore {{count}} space?',
  'data.importVaultTitle_other': 'Restore {{count}} spaces?',
  'data.importVaultDescription':
    'This folder is an export of every space. Each space’s notes and property definitions import into the space of its name, which is created when there is none; the active space stays as it is. History, block ids and the Trash are not restored.',
  'data.importVaultConfirm': 'Restore spaces',
  'data.importVaultExisting': '{{name}}: imported into the existing space',
  'data.importVaultNew': '{{name}}: created',

  // Translators: inserted as {{reason}} in data.importFailedFileDetail ("Failed to import {{name}}:
  // {{reason}}"), so lowercase; its own {{reason}} = the error message.
  'data.importSpaceCreateFailed': 'the space could not be created: {{reason}}',

  // Translators: warning in the import result panel; {{reason}} = the error message.
  'data.importMergeCheckFailed':
    'The import did not run: the pages it would update could not be read: {{reason}}',

  // Translators: link-style toggle under the import result's list of failures and warnings.
  'data.importShowAll': 'Show all',
  'data.importShowLess': 'Show less',

  // Translators: screen-reader names of the two import progress bars (files; blocks of the current
  // file).
  // Accessible names for the two progress bars.
  'data.importFileProgressLabel': 'File import progress',
  'data.importBlockProgressLabel': 'Block import progress',

  // Translators: Settings › Data, Export card: title, "Current space" row (description, button),
  // label of the "All spaces" row, and the result toasts; {{fileName}} = the ZIP's name.
  'data.exportTitle': 'Export all pages',
  'data.exportDesc': 'Download all pages as a ZIP of Markdown files.',
  'data.exportButton': 'Export this space',
  'data.exportCurrentSpaceLabel': 'Current space',
  'data.exportAllSpacesLabel': 'All spaces',
  'data.exportSuccess': 'Exported as {{fileName}}',
  'data.exportFailed': 'Export failed',
  'data.exportNoSpace': "Couldn't export: there's no space left on this device.",

  // Translators: warning toast; {{detail}} = the skipped-item parts below, joined with "; ".
  // Partial-export warning: some pages/attachments were skipped but
  // the ZIP (with an `.agaric/export-report.txt` ledger) still downloaded.
  'data.exportPartial': 'Export finished with some items skipped: {{detail}}',
  'data.exportSkippedPages_one': '{{count}} page skipped',
  'data.exportSkippedPages_other': '{{count}} pages skipped',
  'data.exportSkippedAttachments_one': '{{count}} attachment skipped',
  'data.exportSkippedAttachments_other': '{{count}} attachments skipped',

  // Translators: Settings › Data, Export card, "All spaces" row: description and button.
  // Whole-vault "Export all spaces" action: every space's pages in
  // one ZIP, one top-level folder per space. Separate from the
  // `data.export*` keys above, which only ever cover the active space.
  'data.exportAllSpacesDesc': 'Download every space as a single ZIP, with one folder per space.',
  'data.exportAllSpacesButton': 'Export all spaces',

  // Translators: success toast after saving a file on Android and macOS; {{fileName}} = the saved
  // file's name.
  // Android's file save: every export, attachment and report lands in Downloads.
  'data.savedToDownloads': 'Saved {{fileName}} to Downloads',

  // Translators: Settings › Data, title of the card that holds the "Daily snapshot" row.
  'data.snapshotTitle': 'Backup',

  // Translators: Settings › Data, "Daily snapshot" row (an automatic daily backup copy of the
  // database): label, description, status line ({{time}} = a localized date and time), and the
  // "Open folder" button with its error toast.
  // The daily snapshot row: when the last copy of the database was
  // taken, and on desktop the folder that holds the copies.
  'data.snapshotLabel': 'Daily snapshot',
  'data.snapshotDesc':
    'Agaric saves a copy of your notes every day; restoring one puts it in place of them.',
  'data.snapshotLast': 'Last snapshot: {{time}}',
  'data.snapshotNone': 'No snapshot yet. The first is taken shortly after Agaric starts.',
  'data.snapshotUnreadable': 'The time of the last snapshot could not be read.',
  'data.snapshotOpenFolder': 'Open folder',
  'data.snapshotOpenFolderFailed': 'Could not open the data folder',
  // Translators: Settings › Data, the daily snapshot row's Restore dialog: the button, the dialog
  // title and text, the snapshot picker's label, the confirm button, and two error toasts
  // ({{reason}} = the error message). The restore runs when Agaric starts again.
  'data.snapshotRestoreButton': 'Restore…',
  'data.snapshotRestoreTitle': 'Restore a daily snapshot?',
  'data.snapshotRestoreDesc':
    'Agaric restarts with your notes as they were when the snapshot was taken. Edits and attachments made since then come back only from a paired device that has them, at its next sync. The notes you have now and the files attached since the snapshot are kept beside the database for 30 days, then deleted.',
  'data.snapshotRestoreSelectLabel': 'Snapshot',
  'data.snapshotRestoreConfirm': 'Restore and restart',
  'data.snapshotRestoreListFailed': 'Could not list the snapshots',
  'data.snapshotRestoreFailed': 'The snapshot was not restored: {{reason}}',

  // Translators: Settings › Data, "Markdown mirror" card (Agaric keeps a .md file of every page in
  // a folder the user picks): title, description, the folder row and its buttons. The "Not on this
  // device yet" text replaces the card on phones. A page's history opens from its
  // menu. The 90 days are TOMBSTONE_RETENTION_DAYS in src-tauri/src/maintenance.rs.
  // The Markdown mirror: one `.md` file per page in a folder this
  // device writes to. A file edited elsewhere is read back into its page.
  'data.mirrorTitle': 'Markdown mirror',
  'data.mirrorDesc':
    'Keeps every page as a .md file in a folder you choose, and can read your edits back.',
  'data.mirrorFolderLabel': 'Mirror folder',
  'data.mirrorUnsupported':
    'Only the desktop app keeps this folder; notes written here reach it by sync.',
  'data.mirrorOff': 'Off. No folder chosen.',
  'data.mirrorChooseButton': 'Choose folder…',
  'data.mirrorTurnOffButton': 'Turn off',
  // Translators: Markdown mirror: "Open a folder of notes" keeps an existing folder of
  // Markdown notes (an Obsidian vault) where it is: its notes are imported into a new space named
  // after the folder, then the folder becomes that space's mirror folder. A dialog shows first
  // how the files would change; {{name}} = the folder's name, {{current}}/{{total}} = files
  // imported so far / in all, {{reason}} = the error message. "Import above" is the Import card.
  'data.mirrorAdoptLabel': 'Open a folder of notes',
  'data.mirrorAdoptDesc':
    'Imports an Obsidian vault or a folder of Markdown files into a new space, and leaves the folder in place.',
  'data.mirrorAdoptInfo':
    "The folder becomes the new space's mirror folder, and no file is rewritten or moved. A Logseq graph is imported instead, as Evernote and Org files are.",
  'data.mirrorAdoptButton': 'Open a folder of notes…',
  'data.mirrorAdoptImporting': 'Importing {{current}} of {{total}}…',
  'data.mirrorAdoptCancel': 'Cancel',
  'data.mirrorAdoptLogseq':
    'That folder is a Logseq graph. Logseq graphs are imported, not opened in place: use Import above.',
  'data.mirrorAdoptFailed': 'The folder was not opened: {{reason}}',
  'data.mirrorAdoptTitle': 'Keep “{{name}}” as it is?',
  'data.mirrorAdoptDescription':
    'Its notes are in the new space “{{name}}”. Agaric leaves your files alone until you change a note here. Then it rewrites the changed lines of that note.',
  // Translators: in the same dialog, a line under the text; the ⓘ beside it is named
  // mirrorAdoptPagesInfoLabel for a screen reader and opens mirrorAdoptPagesInfo.
  'data.mirrorAdoptPages': 'Renaming or deleting a page here does the same to its file.',
  'data.mirrorAdoptPagesInfoLabel': 'More about renamed and deleted pages',
  'data.mirrorAdoptPagesInfo':
    'A renamed page renames its file in its folder, and moves it only if the part of its title before the last / changes. The links to it in your other notes change too. The file of a deleted page goes to the system trash.',
  'data.mirrorAdoptConfirm': 'Keep it in place',
  'data.mirrorAdoptDecline': 'Not now',
  'data.mirrorAdoptChangesHeading_one': '{{count}} file has lines Agaric would write differently',
  'data.mirrorAdoptChangesHeading_other':
    '{{count}} files have lines Agaric would write differently',
  'data.mirrorAdoptNoChanges': 'Agaric reads every note as it is written.',
  'data.mirrorAdoptLeftAloneHeading_one':
    '{{count}} file left alone: no note Agaric imported, or not UTF-8',
  'data.mirrorAdoptLeftAloneHeading_other':
    '{{count}} files left alone: no notes Agaric imported, or not UTF-8',
  'data.mirrorAdopted': 'Agaric keeps “{{name}}” in step with its space.',

  // Translators: Markdown mirror: error toast, and a status line when the mirror stopped;
  // {{reason}} = the error message.
  'data.mirrorFailed': 'The mirror folder was not changed: {{reason}}',
  'data.mirrorPaused': 'Paused: {{reason}}',
  // Translators: why the mirror is paused, as {{reason}} above. {{folder}} = the folder's path,
  // {{error}} = the error message; the Adopted ones are for a folder of notes opened in place.
  'data.mirrorPausedByFolderMissing': 'the folder {{folder}} is missing',
  'data.mirrorPausedByOtherDevice':
    "the folder's .agaric-mirror marker names another device: two devices cannot mirror to one folder, so choose an empty folder for this device",
  'data.mirrorPausedByMarkerMissing':
    "the folder has no .agaric-mirror marker, so it may no longer be this device's mirror: put the file back if it was deleted by mistake, or choose an empty folder",
  'data.mirrorPausedByMarkerUnreadable': "the folder's marker cannot be read: {{error}}",
  'data.mirrorPausedByEmptied':
    'the folder {{folder}} is empty; choose it again to write every page there',
  'data.mirrorPausedByEmptiedAdopted':
    'the folder {{folder}} is empty; put its files back, or turn the mirror off',
  'data.mirrorPausedByRestored':
    'a daily snapshot was restored, and files in the folder may be newer than the notes; sync with your paired devices, then choose the folder again to resume. Reading changes back was turned off',
  'data.mirrorPausedByRestoredAdopted':
    'a daily snapshot was restored, and files in the folder may be newer than the notes; sync with your paired devices, then turn the mirror off, which leaves every file as it is, and open the folder of notes again, which imports it into a new space',
  'data.mirrorPausedByBehind':
    "the vault is older than the folder, as after a restore from a backup or a new start; choose the folder again to write this vault's pages there, which removes no file and writes over none, or choose another folder",
  'data.mirrorPausedByBehindAdopted':
    'the vault is older than the folder, as after a restore from a backup or a new start; turn the mirror off, which leaves every file as it is, and open the folder of notes again, which imports it into a new space',
  'data.mirrorPausedByNotStarted': 'the mirror could not start: {{error}}',
  'data.mirrorPausedFolderMissing': 'The Markdown mirror is paused: its folder is missing',
  'data.mirrorPausedNotice': 'The Markdown mirror is paused',

  // Translators: Markdown mirror: lists of files changed outside Agaric or failing (headings,
  // empty message, rows: {{path}} = file path, {{message}} = one of
  // the mirrorFailedBy reasons below), and a warning toast after a file was read in ({{count}} =
  // number of warnings, {{first}} = the first warning).
  'data.mirrorDivergedHeading': 'Changed outside Agaric; not read in yet',
  'data.mirrorDivergedNone': 'No file has changed outside Agaric.',
  'data.mirrorFailedHeading': 'Could not be written or read',
  'data.mirrorIngestedWarnings_one': '{{path}} was read in with a warning: {{first}}',
  'data.mirrorIngestedWarnings_other': '{{path}} was read in with {{count}} warnings: {{first}}',
  // Translators: The same warning toast when several files were read in with warnings at once;
  // {{count}} = number of files.
  'data.mirrorIngestedWarningsFiles_one': '{{count}} file was read in with warnings',
  'data.mirrorIngestedWarningsFiles_other': '{{count}} files were read in with warnings',
  'data.mirrorFailedItem': '{{path}}: {{message}}',

  // Translators: why one file of the Markdown mirror could not be written or read, after its path
  // and a colon ("Personal/Alpha.md: "); "it" is the file. {{error}} = the system's own words, in
  // English; {{title}} = a page's title.
  'data.mirrorFailedByNoAccess': 'Agaric is not allowed to read or write it',
  'data.mirrorFailedByDiskFull': 'the disk is full',
  'data.mirrorFailedByDisk': 'it could not be read or written: {{error}}',
  'data.mirrorFailedByNotUtf8': 'it is not UTF-8 text; save it as UTF-8',
  'data.mirrorFailedByEmpty': 'it is empty, so its page keeps its blocks',
  'data.mirrorFailedByTitleTaken': 'the space already has a page titled “{{title}}”',
  'data.mirrorFailedByOutsideSpaces': "files are read only inside a space's folder",
  'data.mirrorFailedByMovedOutsideSpaces':
    'it was moved out of the space folders; move it back into one',
  'data.mirrorFailedBySpaceNotMirrored': 'it was moved to a space that is not mirrored',
  'data.mirrorFailedByLosesProperties':
    'that space defines its properties differently, so moving it there would remove values; move the page in Agaric',

  // Translators: Markdown mirror: toast after pages changed because their files were deleted,
  // renamed or moved, or added in the mirror folder outside Agaric. One page is named ({{path}} =
  // its file's path in the folder); several are counted: {{changes}} = the counts below joined as
  // a list ("1 page moved to the Trash, 2 new pages"), {{count}} = number of pages. Its button
  // opens the Trash.
  'data.mirrorReadBackTrashed':
    '{{path}} was deleted from the mirror folder, so its page moved to the Trash',
  'data.mirrorReadBackRenamed':
    '{{path}} was renamed or moved in the mirror folder, and its page with it',
  'data.mirrorReadBackCreated': '{{path}} was added to the mirror folder and is now a page',
  'data.mirrorReadBackSeveral': 'From changes in the mirror folder: {{changes}}',
  'data.mirrorReadBackTrashedCount_one': '{{count}} page moved to the Trash',
  'data.mirrorReadBackTrashedCount_other': '{{count}} pages moved to the Trash',
  'data.mirrorReadBackRenamedCount_one': '{{count}} page renamed or moved',
  'data.mirrorReadBackRenamedCount_other': '{{count}} pages renamed or moved',
  'data.mirrorReadBackCreatedCount_one': '{{count}} new page',
  'data.mirrorReadBackCreatedCount_other': '{{count}} new pages',

  // Translators: Markdown mirror: switch row that reads outside edits of the files back into Agaric
  // (label, description), and its error toast; {{reason}} = the error message.
  'data.mirrorReadBackLabel': 'Read changes back',
  'data.mirrorReadBackDesc':
    'What you change, add, rename or delete in the folder changes in Agaric too.',
  'data.mirrorReadBackInfo':
    "A page's history can take back an edit that was read in. A deleted file moves its page to the Trash, which deletes it for good after 90 days. When this is off, Agaric still writes the files, and never overwrites one changed elsewhere.",
  'data.mirrorReadBackFailed': 'Reading changes back was not changed: {{reason}}',

  // Translators: Markdown mirror: heading of the list of spaces to mirror (checkboxes), and its
  // error toast; {{reason}} = the error message.
  'data.mirrorSpacesHeading': 'Spaces mirrored',
  'data.mirrorSpaceFailed': 'Which spaces are mirrored was not changed: {{reason}}',

  // Translators: Markdown mirror: switch row that copies attachments into the folder (label,
  // description), and its error toast; {{reason}} = the error message.
  'data.mirrorCopyFilesLabel': 'Copy attachments into the folder',
  'data.mirrorCopyFilesDesc':
    'Copies the images and files your pages link into an assets folder beside them.',
  'data.mirrorCopyFilesFailed': 'Copying attachments was not changed: {{reason}}',

  // Translators: Markdown mirror: switch row that makes Agaric ask before reading in many files of
  // a space changed or deleted outside Agaric at once (label, description), and its error toast;
  // {{reason}} = the error message.
  'data.mirrorAskMassChangeLabel': 'Ask before reading in many changes',
  'data.mirrorAskMassChangeDesc':
    'When many files change or vanish at once, Agaric asks before it reads them in.',
  'data.mirrorAskMassChangeInfo':
    'This protects your notes when a folder is deleted by mistake. Turn it off if you often change many files on purpose, such as renaming a note that many others link to.',
  'data.mirrorAskMassChangeFailed':
    'Asking before reading in many changes was not changed: {{reason}}',

  // Translators: Markdown mirror: shown when Agaric stopped reading back because many files of a
  // space changed or vanished at once: the read-in question's text in that case, a sentence saying
  // asking can be turned off, and a button that moves to the "Ask before reading in many changes"
  // switch.
  'data.mirrorReadMassChangeDesc':
    'Many files of a space changed or vanished outside Agaric at once, so Agaric asks before reading them in. Reading them in applies every change listed, and a page whose file was deleted moves to the Trash.',
  'data.mirrorMassChangeTurnOff':
    'If you change many files at once on purpose, such as renaming a note that many others link to, you can stop Agaric asking.',
  'data.mirrorMassChangeShowSetting': 'Show the setting',
  // Translators: button beside "many files changed at once" in the card; it opens the question
  // that lists those files and reads them in.
  'data.mirrorMassChangeReview': 'Review…',

  // Translators: Markdown mirror: toast when Agaric stopped reading back because many files of one
  // or more spaces changed or vanished outside Agaric at once; {{spaces}} = the spaces' folder
  // names joined as a list ("Work and Home"). It stays until closed; its button opens
  // Settings › Data, where the same sentence stands in the mirror's card, with one space's name.
  'data.mirrorHeld':
    'Many files in {{spaces}} changed or vanished outside Agaric at once, so nothing is read back until you review them',

  // Translators: ConfirmDialog when "Read changes back" is turned on, or a folder is chosen, while
  // files there changed outside Agaric; {{count}} = number of files; its two buttons. The files are
  // listed under three headings by what reading them in does: edited files, files that are new
  // (or a page's file moved), and files that are gone (deleted, or a page's file moved).
  'data.mirrorReadPendingTitle': 'Read in what changed?',
  'data.mirrorReadPendingDesc_one':
    'This file changed outside Agaric and has not been read in. Turning reading back on reads it in.',
  'data.mirrorReadPendingDesc_other':
    'These {{count}} files changed outside Agaric and have not been read in. Turning reading back on reads them in.',
  'data.mirrorPendingEdited': 'Edited: read into their pages',
  'data.mirrorPendingNew': 'New: each becomes a page, or is the new place of a moved file',
  'data.mirrorPendingGone': 'Gone: their pages move to the Trash, unless the file was moved',
  'data.mirrorReadPendingConfirm': 'Read them in',
  'data.mirrorReadPendingCancel': 'Keep it off',

  // Translators: warning toast when "Export all spaces" finds no space to export.
  // The vault genuinely has no spaces at all — distinct from a space that
  // simply has no pages, so an empty ZIP is never downloaded silently.
  'data.exportAllSpacesNoSpaces': 'No spaces to export',
}
