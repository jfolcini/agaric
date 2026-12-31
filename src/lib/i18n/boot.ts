/**
 * i18n namespace: boot
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const boot: Record<string, string> = {
  // Translators: BootGate, the full-screen screen shown while Agaric starts: the loading text,
  // and the heading of the error screen shown when startup fails.
  'boot.starting': 'Starting Agaric\u2026',
  'boot.failedToStart': "Agaric couldn't open your notes",
  'boot.failedToStartHint': 'They may still be fine. Try again, or go back to a daily snapshot.',
  'boot.failedToStartHintPhone':
    'They may still be fine. Remove Agaric from the recent apps and open it again.',
  // Translators: replaces "Starting Agaric…" on the same screen when the start takes more than a
  // few seconds, which happens after an update while the notes are backed up and converted.
  // Calm, and it must ask the person not to close the app.
  'boot.preparingNotes':
    'Getting your notes ready\u2026 After an update this can take a few minutes. Keep Agaric open.',

  // Translators: toast (brief pop-up) at startup: unsaved typing from before the app last closed
  // was recovered; {{count}} = number of recovered drafts.
  'boot.recoveredDrafts_one': 'Recovered {{count}} unsaved draft',
  'boot.recoveredDrafts_other': 'Recovered {{count}} unsaved drafts',

  // Translators: BootGate startup-error screen: a small link-style toggle that shows or hides the
  // technical error details, and a button that copies them ("Copied!" briefly replaces its label).
  'boot.showDetailsButton': 'Show details',
  'boot.hideDetailsButton': 'Hide details',
  'boot.copyDiagnosticsLabel': 'Copy diagnostics',
  'boot.copiedLabel': 'Copied!',

  // Translators: warning toast at startup that stays until the user closes it.
  // Boot op-log replay failure — the materialized view may be
  // stale/incomplete. Surfaced as a persistent warning so the user knows
  // before layering more edits on top (nothing is lost — the op log is
  // canonical — but a restart usually re-runs recovery cleanly).
  'boot.recoveryDegradedBody':
    'Your notes are safe, but recent edits may be missing until you restart.',

  // Translators: warning toast at startup that stays until closed, with a "Review" button that
  // opens Settings › Sync & devices; {{count}} = number of changes received from another device.
  // Shown only on the boot that moved inbound sync deltas to quarantine.
  'boot.syncQuarantinedBody_one':
    '{{count}} change from another device could not be applied. It has been kept, not lost.',
  'boot.syncQuarantinedBody_other':
    '{{count}} changes from another device could not be applied. They have been kept, not lost.',

  // Translators: warning toast after a start, which stays until closed. The person pressed
  // Restore in Settings › Data, Agaric restarted, and the snapshot (a daily copy of the notes)
  // could not be put back. {{reason}} = the error, in English; {{snapshot}} = the file's path.
  'boot.restoreGivenUp':
    'The snapshot was not restored, and your notes are as they were. What stopped it: {{reason}}. The snapshot: {{snapshot}}',

  // Translators: error message on the BootGate startup-error screen, under "Agaric couldn't open your notes".
  // A space is a separate set of pages, such as "Personal" or "Work".
  // Generic fallback shown on the BootGate error screen when
  // `refreshAvailableSpaces()` hard-fails during boot (no space list loaded)
  // and the caught value carries no readable message of its own.
  'boot.spacesLoadFailed': "Agaric couldn't read your spaces. Close it and open it again.",

  // Translators: WelcomeModal, the welcome dialog on first launch: title and subtitle.
  'welcome.title': 'Welcome to Agaric',
  'welcome.description':
    'Notes, a daily journal and tasks in one place. Everything stays on your devices.',

  // Translators: WelcomeModal. "Start writing" is the main button and opens today's page. Then three
  // rows, each a title and one line: the example page, Settings › Data (import), and Settings › Sync &
  // devices (pairing), whose title is the "computer" one on a phone or tablet.
  'welcome.getStarted': 'Start writing',
  'welcome.examplePage': 'Look around an example page',
  'welcome.examplePageDesc': 'Links, tags and tasks you can try out.',
  'welcome.importNotes': 'Bring in my notes',
  'welcome.importNotesDesc': 'From Obsidian, Logseq, Notion, Evernote, Joplin or Markdown files.',
  'welcome.pairDevice': 'Connect my other device',
  'welcome.pairComputer': 'Connect to my computer',
  'welcome.pairDesc': 'Keep both in step.',

  // Translators: toast when the example page could not be made; it has a Retry button.
  'welcome.examplePageFailed': 'Failed to create the example page',

  // Translators: the example page, made in the user's own notes: its title, the title and only line
  // of the page it links to, and the name of the tag it uses (one word, no spaces).
  'welcome.examplePageTitle': 'Start here',
  'welcome.exampleIdeasTitle': 'Ideas',
  'welcome.exampleIdeasLine': 'Lines that link here are listed below.',
  'welcome.exampleTagName': 'example',

  // Translators: the lines of the example page, in order; each is the thing it talks about (a
  // checkbox stands before "Tick this box", the "Tab" line sits under the one before it, so it can move out first). {{ideas}}
  // is a link to the page "Ideas", which the last line names too, and {{tag}} the tag "example". Keep "/", "[[", ⋯, ⋮ and the key
  // names. "Undo" is the toolbar button's name. A "Touch" line replaces the one before it on a phone
  // or tablet.
  'welcome.exampleBlock': 'This line is a block. Press Enter for another one.',
  'welcome.exampleTask': 'Tick this box.',
  'welcome.exampleDue': 'This one is due today. Click the date to change it.',
  'welcome.exampleDueTouch': 'This one is due today. Tap the date to change it.',
  'welcome.exampleUnder': 'Lines can sit under other lines.',
  'welcome.exampleIndent': 'Shift+Tab moves this line out, Tab moves it back in.',
  'welcome.exampleIndentTouch': 'Swipe left to move this line out, right to move it back in.',
  'welcome.exampleSlash': 'On a new line, type / to add anything: a heading, a table, a photo.',
  'welcome.exampleLink': 'This is a link: {{ideas}}. Type [[ to make your own.',
  'welcome.exampleTags': 'Tags gather lines from everywhere: {{tag}}.',
  'welcome.exampleUndo': 'Deleted something? Undo brings it back, and the Trash keeps it too.',
  'welcome.exampleUndoTouch':
    "Deleted something? Undo is in the toolbar's ⋯, and the Trash keeps it too.",
  'welcome.exampleDone': 'Done? Move this page and Ideas to the Trash, each from its ⋮ menu.',

  // Translators: sheet shown once on phones and tablets, after the first line is written, to teach
  // touch gestures: title, close button, then two rows, each a title and a description.
  'gestures.coachmark.title': 'Two gestures worth knowing',
  'gestures.coachmark.dismiss': 'Got it',
  'gestures.swipe.title': 'Swipe a line',
  'gestures.swipe.desc':
    'Swipe right to move a line in, left to move it out. Keep going left to delete.',
  'gestures.longPress.title': 'Hold a line',
  'gestures.longPress.desc': 'Hold a line, then drag to move it, or let go to open its menu.',

  // Translators: first row of Settings › About, and the button that opens what it names: the
  // reference of shortcuts and syntax. Without a keyboard the reference is the "Writing guide", which
  // guideDescription also introduces.
  'help.referenceTitle': 'Shortcuts and syntax',
  'help.referenceDescription': 'Every keyboard shortcut, and what you can type in a line.',
  'help.guideTitle': 'Writing guide',
  'help.guideDescription': 'What you can type in a line, and what it becomes.',
  'help.referenceButton': 'Open',
  'help.referenceButtonLabel': 'Open {{name}}',

  // Translators: Settings › About, "Guides" row: label and description; its button is "Open".
  'help.howToTitle': 'Guides',
  'help.howToDescription':
    'How to keep a journal, link your notes or plan your tasks, step by step. They open in your browser, in English.',
  // Translators: Settings › About, "Report a bug" row: label, description, and the button that
  // opens the bug report dialog.
  'help.reportBugTitle': 'Report a bug',
  'help.reportBugDescription':
    'Send us what happened and, if you like, the recent logs from this device.',
  'help.reportBugButton': 'Report a bug',

  // Translators: Settings › About, "Updates" row on desktop: label, description, the check button
  // and its label while checking.
  'help.updateTitle': 'Updates',
  'help.updateDescription':
    'Agaric checks for updates automatically when it starts. You can also check manually.',
  'help.updateCheckNowButton': 'Check for updates now',
  'help.updateCheckingLabel': 'Checking...',
  // Translators: status lines under the row; {{ago}} = a relative time such as "5m ago",
  // {{version}} = a version number such as 1.4.2.
  'help.updateLastCheckedLabel': 'Last checked {{ago}}',
  'help.updateLastCheckedNever': 'Never checked',
  'help.updateUpToDateLabel': 'Up to date (v{{version}})',
  'help.updateUpToDateLabelNoVersion': 'Up to date',
  'help.updateAvailableStatus': 'Update available: v{{version}}',
  'help.updateCheckFailedLabel': "Couldn't check for updates. Are you online?",
  'help.updateTryAgain': 'Try again',
  'help.version': 'Version {{version}}',
  'help.copyVersion': 'Copy version',
  'help.versionCopied': 'Version copied',
  'help.versionCopyFailed': "Couldn't copy the version",
  // Translators: toast when a new version is found, with Install & restart / Later buttons;
  // {{version}} = a version number such as 1.4.2.
  'help.updateAvailableToast': 'Agaric {{version}} is available',
  'help.updateInstallActionLabel': 'Install & restart',
  'help.updateLaterActionLabel': 'Later',
  // Translators: toast after a manual check finds no newer version.
  'help.updateNoneFoundToast': "You're on the latest version",
  // Translators: toast when installing an update fails and no reason is known.
  'help.updateInstallFailedToast': 'Update install failed',
  // Translators: toast when installing an update fails; {{reason}} = why, in the system's words.
  'help.updateInstallFailedReason': 'Update install failed: {{reason}}',
  // Translators: on Android, replaces the description; the button opens the download page
  // (an APK is the Android app file).
  'help.updateMobileHint':
    'Once a day Agaric looks for a newer version; install it from the GitHub releases page.',
  'help.updateOpenReleasesButton': 'Open releases page',
  // Translators: on a copy installed from an app store or a Linux package manager
  // (Microsoft Store, Snap Store, Google Play), replaces the description and the
  // update button.
  'help.updatePackageManagedHint':
    'Updates come from the store or package manager you installed Agaric from.',
}
