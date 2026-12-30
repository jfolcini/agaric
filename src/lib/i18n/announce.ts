/**
 * i18n namespace: announce
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const announce: Record<string, string> = {
  // Translators: Announcer: live announcements, spoken by the screen reader after an action and
  // never seen. These follow Journal shortcuts that go to the previous / next period, or to today.
  'announce.navigatedToPrevious': 'Navigated to previous day/week/month',
  'announce.navigatedToNext': 'Navigated to next day/week/month',
  'announce.jumpedToToday': 'Jumped to today',

  // Translators: Announcer (spoken by the screen reader) after a new page is created.
  'announce.newPageCreated': 'New page created',

  // Translators: Announcer (spoken) after switching views; {{view}} = a view name such as
  // "Search" or "Pages" (the sidebar.* names).
  // Single announcement for every `currentView` switch (palette
  // `go-<view>` commands, sidebar clicks, keyboard shortcuts), replacing
  // the one-off `announce.searchOpened` that only the `focusSearch`
  // shortcut used. `{{view}}` is the localized nav-item label (e.g.
  // `sidebar.search`, `sidebar.pages`).
  'announce.navigatedTo': 'Navigated to {{view}}',

  // Translators: Announcer (spoken) after the "repeat last command" shortcut re-runs the last
  // command-palette command, and after Escape closes every open popup and dialog.
  // runLastCommand global shortcut announcement.
  'announce.ranLastCommand': 'Re-ran last command',
  'announce.overlaysClosed': 'Overlays closed',

  // Translators: Announcer (spoken) when a block enters editing; {{preview}} = the first 50
  // characters of its text, or "empty block" when it has none (inserted mid-sentence: lowercase).
  'announce.editingBlock': 'Editing block: {{preview}}',
  'announce.emptyBlock': 'empty block',

  // Translators: Announcer (spoken) after block actions in the editor; indented / outdented =
  // moved one level deeper / shallower in the outline.
  'announce.blockDeleted': 'Block deleted',
  'announce.blockIndented': 'Block indented',
  'announce.blockDedented': 'Block outdented',
  'announce.blockCreated': 'Block created',
  'announce.blockMovedUp': 'Block moved up',
  'announce.blockMovedDown': 'Block moved down',

  // Translators: Announcer (spoken) when moving, indenting or outdenting a block failed.
  // R6: announced when a move/indent fails so assistive tech does not
  // report a phantom success. Paired with the toast in the store action.
  'announce.moveFailed': 'Move failed',

  // Translators: Announcer (spoken) after a block's nested children are hidden / shown again.
  'announce.blockCollapsed': 'Block collapsed',
  'announce.blockExpanded': 'Block expanded',

  // Translators: Announcer (spoken) after a block's task state, priority, due or scheduled date changes;
  // {{state}} = a task state such as "To do" (or "none"); {{level}} = the priority as its
  // chip shows it, "P1"; {{date}} = a day in full, "Wednesday, June 17, 2026".
  'announce.taskState': 'Task state: {{state}}',
  'announce.prioritySet': 'Priority set to {{level}}',
  'announce.priorityCleared': 'Priority removed',
  'announce.dueDateSet': 'Due date set to {{date}}',
  'announce.scheduledDateSet': 'Scheduled date set to {{date}}',

  // Translators: Announcer (spoken) in the PairingDialog (linking a new device) as the pairing
  // session nears its end; {{seconds}} = seconds left.
  'announce.pairingCountdown': 'Pairing session expires in {{seconds}} seconds',
  'announce.pairingCountdownMinute': 'Pairing session expires in 1 minute',
  'announce.pairingExpired': 'Pairing session expired',

  // Translators: Announcer (spoken) in the PairingDialog as pairing goes on or fails; the
  // passphrase is the words the user enters on both devices to confirm.
  // Waiting-state transitions, announced once per transition (not
  // per tick) so screen-reader users learn the outcome without being spammed.
  'announce.pairingWaiting': 'Waiting for the other device to confirm pairing',
  'announce.pairingProofRejected': 'Pairing passphrase did not match',
  'announce.pairingWaitTimedOut': 'Pairing timed out waiting for the other device',

  // Translators: Announcer (spoken) when blocks are selected in the editor; {{count}} = number of
  // selected blocks.
  'announce.blocksSelected_one': '{{count}} block selected',
  'announce.blocksSelected_other': '{{count}} blocks selected',
  'announce.selectionCleared': 'Selection cleared',

  // Translators: Announcer (spoken) in the History view (log of every edit) after undoing selected
  // changes or restoring to an earlier point; {{count}} = number of changes ("operations").
  'announce.opsReverted_one': '{{count}} operation reverted',
  'announce.opsReverted_other': '{{count}} operations reverted',

  // Translators: Announcer (spoken) when a sync with the user's other devices starts.
  'announce.syncStarted': 'Sync started',

  // Translators: Announcer (spoken) after a task's date is removed.
  'announce.dateCleared': 'Date cleared',

  // Translators: Announcer (spoken) after adding or removing a page alias (another name the page
  // can be linked by) in the PageHeader.
  'announce.aliasAdded': 'Alias added',
  'announce.aliasRemoved': 'Alias removed',

  // Translators: spoken when "Read aloud" (the device reading the page out loud) is stopped or
  // reaches the end.
  'announce.readAloudStopped': 'Stopped reading aloud',
  'announce.readAloudFinished': 'Finished reading aloud',

  // Translators: Announcer (spoken by the screen reader) when the in-page find toolbar opens.
  'announce.findInPageOpened': 'Find in page opened',
}
