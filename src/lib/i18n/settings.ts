/**
 * i18n namespace: settings
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const settings: Record<string, string> = {
  // Translators: Not currently shown in the app. Screen-reader label of a remove (×) button for
  // a task state in a list of states; {{state}} = a task-state keyword such as DOING.
  'settings.removeState': 'Remove state {{state}}',

  // Translators: Settings › General: the "Launch on login" switch row (label and the description
  // under it), and the error toast (brief pop-up) when the switch cannot be changed.
  'settings.autostart.description': 'Start Agaric automatically when you sign into your computer.',
  'settings.autostart.label': 'Launch on login',
  'settings.autostart.toggleFailed': "Couldn't update launch-on-login setting",

  // Translators: Settings › General: the switch that keeps Agaric running after its window is
  // closed (label, description, and the toast when the tray icon could not be made or removed;
  // the toast quotes the label).
  'settings.keepRunning.label': 'Keep running when I close the window',
  'settings.keepRunning.description':
    'Reminders, quick capture and sync go on, with an icon in the system tray.',
  'settings.keepRunning.info': 'If you see no icon, start Agaric again to bring the window back.',
  'settings.keepRunning.failed':
    'Could not update the tray icon, so "Keep running when I close the window" was set back.',
  // Translators: The tray icon's menu (with "Quick capture" and "Today" between the two), then the
  // system notification shown the first time the window is hidden: its title and its text.
  'tray.open': 'Open Agaric',
  'tray.quit': 'Quit',
  'tray.hiddenTitle': 'Agaric keeps running',
  'tray.hiddenBody': 'Quit it from the icon in the tray.',

  // Translators: Settings › About: the "Debug mode" switch row and its description.
  'settings.debugMode.label': 'Debug mode',
  'settings.debugMode.description':
    'Adds technical codes to error messages, for when you report a problem.',

  // Translators: Settings › About: row that reopens the first-run welcome window (title,
  // description, button).
  // Re-entry into the first-run welcome tour.
  'settings.showWelcomeTour.title': 'Show the welcome again',
  'settings.showWelcomeTour.description':
    'Open the first-run welcome window again, with its example page.',
  'settings.showWelcomeTour.button': 'Show welcome',

  // Translators: Settings tab names, listed in the Settings side rail (a dropdown on phones);
  // keep them short. Spaces = separate workspaces such as Work and Personal.
  'settings.tabGeneral': 'General',
  'settings.tabSpaces': 'Spaces',

  // Translators: Settings › Spaces: intro text, then the "Space at startup" dropdown row (which
  // space the app opens in) and its first option, "Last used" (the space you were in last).
  'settings.spaces.description':
    'Spaces keep notes such as work and personal apart; pages, tags and links never cross between them.',
  'settings.spaces.openOnLaunchLabel': 'Space at startup',
  'settings.spaces.openOnLaunchHelp':
    'The space this device opens in when Agaric starts. Last used keeps the space you were in.',
  'settings.spaces.lastUsed': 'Last used',

  // Translators: Settings tab names (side rail; keep short). Properties = typed fields attached
  // to blocks; Editor = options of the text editor.
  'settings.tabProperties': 'Properties',
  'settings.tabAppearance': 'Appearance',
  'settings.tabEditor': 'Editor',

  // Translators: Settings › Editor: "Edit pages as" dropdown, its description and its options:
  // "Blocks" (one block at a time) and "Page" (the whole page as one document); use the same
  // words as the edit-mode switch in the page header. The second description is shown where there is
  // a keyboard; {{keys}} is a key combination; keep it.
  'settings.editor.editModeLabel': 'Edit pages as',
  'settings.editor.editModeHelp': 'Edit one block at a time, or the whole page as one text.',
  'settings.editor.editModeHelpKeys':
    'Edit one block at a time, or the whole page as one text; {{keys}} switches the page on screen.',
  'settings.editor.editModeBlocks': 'Blocks',
  'settings.editor.editModePage': 'Page',

  // Translators: Settings › Editor: on/off switch rows, each a label and the description under
  // it. ":" and ":joy" are characters the user types; keep them. Tab, Shift+Tab and
  // Escape are keys. Settings › Keyboard and Indent block are names on screen: keep them the same.
  'settings.editor.emojiPickerLabel': 'Emoji picker',
  'settings.editor.emojiPickerHelp': 'Type : and a name, as in :joy, to insert an emoji.',
  'settings.editor.tabIndentLabel': 'Tab indents blocks',
  'settings.editor.tabIndentHelp':
    'Tab and Shift+Tab indent and outdent blocks, instead of moving the focus.',
  'settings.editor.tabIndentInfo':
    'When this is off, indent from the block’s menu, or give Indent block a key in Settings › Keyboard. Either way, Escape leaves the editor.',
  'settings.editor.revealMarkdownLabel': 'Show Markdown syntax around the cursor',
  'settings.editor.revealMarkdownHelp':
    'Shows the Markdown signs of formatted text, a heading or a link while the cursor is in it.',
  'settings.editor.revealMarkdownInfo':
    'Delete a sign to remove the formatting, lower a heading or unlink the text. Beside a page, a tag or a block reference, the brackets are there to read only.',

  // Translators: Settings › Editor: "External images" dropdown (images loaded from other
  // websites): label, description, its three options, the heading over remembered domains, and
  // the screen-reader label of each domain chip's remove button ({{host}} = a domain like
  // "example.com"). "Load" in the description is the button shown on a blocked image; use the
  // same word.
  // External-image load policy (privacy-first default: Click).
  'settings.editor.externalImageLabel': 'External images',
  'settings.editor.externalImageHelp':
    'Loading an image from another website tells that site you opened the page.',
  'settings.editor.externalImageInfo':
    'Load on a blocked image remembers its website for next time. Images on this device, pasted or attached, are never affected.',
  'settings.editor.externalImageAlways': 'Always load',
  'settings.editor.externalImageClick': 'Ask each time (recommended)',
  'settings.editor.externalImageNever': 'Never load',
  'settings.editor.externalImageAllowedHosts': 'Allowed image domains',
  'settings.editor.externalImageRemoveHost': 'Remove {{host}}',

  // Translators: Settings › Editor: on/off switch row for link previews (the title and icon of a
  // web link, shown on hover).
  'settings.editor.linkPreviewLabel': 'Fetch link previews on hover',
  'settings.editor.linkPreviewHelp':
    'Pointing at a link fetches its title and icon, which tells that site you have it.',
  'settings.editor.linkPreviewInfo':
    'When this is off, previews fetched before still show, and a link you paste or insert is still fetched once.',

  // Translators: Settings tab names (side rail; keep short). "Sync & devices" = syncing between
  // your own paired devices; "Data" = import and export.
  'settings.tabSync': 'Sync & devices',
  'settings.tabData': 'Data',

  // Translators: Settings tab name (side rail; keep short): the integrity check and the status
  // of background tasks.
  // The `status` id stays for `?settings=status`, deep links and `go-status`.
  'settings.tabStatus': 'App health',

  // Translators: Settings › General: Language dropdown: label, description, and its "System"
  // option (follow the device language). The other options are language names, not here.
  // UI language. `System` follows the device language list; the
  // other options name each language in itself (`LOCALES` in `locales.ts`),
  // so they are not catalog keys.
  'settings.languageLabel': 'Language',
  'settings.languageHelp': 'System follows your device language.',
  'settings.languageSystem': 'System',

  // Translators: Settings › Appearance: Theme (color scheme) and its options, one card each. "System" =
  // follow the device's light/dark setting. Solarized, Dracula and One Dark Pro are names of
  // popular color schemes; keep the names, translate only "Light" / "Dark".
  'settings.themeLabel': 'Theme',
  'settings.themeLight': 'Light',
  'settings.themeDark': 'Dark',
  'settings.themeSystem': 'System',
  'settings.themeSolarizedLight': 'Solarized Light',
  'settings.themeSolarizedDark': 'Solarized Dark',
  'settings.themeDracula': 'Dracula',
  'settings.themeOneDarkPro': 'One Dark Pro',

  // Translators: Settings › Appearance: "Note text size" dropdown: label, description, options.
  'settings.fontSizeLabel': 'Note text size',
  'settings.fontSizeHelp': 'Only the text of your notes, not the rest of the app.',
  'settings.fontSizeSmall': 'Small',
  'settings.fontSizeMedium': 'Medium',
  'settings.fontSizeLarge': 'Large',

  // Translators: Settings › Appearance: heading of the card where people pick how the app and their
  // notes look; then "Look" (a set of colours and pictures): label, description, the line shown
  // instead while a theme such as Dracula is on (it quotes the theme names Light, Dark and System),
  // and the looks, each with a few words under its name. A spore print is the pattern a
  // mushroom's cap leaves on paper; fly agaric is the red mushroom with white spots; foxfire is
  // the glow of some mushrooms in a dark forest.
  'settings.makeItYours': 'Make it yours',
  'settings.lookLabel': 'Look',
  'settings.lookHelp':
    'Colors, type and a picture beside each journal day. Light or dark follows the theme.',
  'settings.lookPlainOnly':
    'Looks are off while your system asks for more contrast or its own colors.',
  'settings.lookUnavailable': 'Looks work with Light, Dark and System.',
  'settings.lookPlain': 'Plain',
  'settings.lookPlainHelp': 'Ink on paper',
  'settings.lookSpore': 'Spore print',
  'settings.lookSporeHelp': 'Cream, a book face',
  'settings.lookFlyAgaric': 'Fly agaric',
  'settings.lookFlyAgaricHelp': 'The red cap, big titles',
  'settings.lookFoxfire': 'Foxfire',
  'settings.lookFoxfireHelp': 'Forest green, soft light',

  // Translators: "Accent" (the color of buttons, icons and links): label, description, and its two
  // named choices beside the swatches.
  'settings.accentLabel': 'Accent',
  'settings.accentHelp':
    'Buttons, icons, links and selected rows. When your system asks for more contrast, the theme’s own colors are used.',
  'settings.accentDefault': 'Theme default',
  'settings.accentSpace': 'Each space’s own',

  // Translators: "Note typeface" (the font of note text): label, description, and the cards, each
  // named after a font. Inter, Literata and Hyperlegible are names: keep them. "System" = the
  // device's own font. The sample is shown in each font, in little room: two words.
  'settings.noteFontLabel': 'Note typeface',
  'settings.noteFontHelp':
    'Your notes, and page and day titles. Buttons, menus and code keep theirs.',
  'settings.noteFontInter': 'Inter',
  'settings.noteFontLiterata': 'Literata',
  'settings.noteFontHyperlegible': 'Hyperlegible',
  'settings.noteFontSystem': 'System',
  'settings.noteFontSample': 'Your notes',

  // Translators: "Code typeface" (the font of code): label, description, and the cards, beside
  // "System" from above. "JetBrains Mono" is a font's name: keep it. "Other…" opens a field for
  // the name of a font installed on the computer, with its label and a line under it.
  'settings.codeFontLabel': 'Code typeface',
  'settings.codeFontHelp': 'Code in your notes and everywhere else in the app.',
  'settings.codeFontJetBrainsMono': 'JetBrains Mono',
  'settings.codeFontOther': 'Other…',
  'settings.codeFontNameLabel': 'Font name',
  'settings.codeFontNameHelp':
    'A font installed on this device. If it isn’t, code shows in the system’s.',

  // Translators: Settings › Appearance: Custom CSS row (your own stylesheet): label and
  // description, screen-reader label of the text box, and a button that opens the online list
  // of style tokens. Keep "agaric://settings/safe-mode" as written: it is an address to type.
  'settings.customCssLabel': 'Custom CSS',
  'settings.customCssHelp': 'Your own stylesheet, applied after the app’s.',
  'settings.customCssInfo':
    'Only the documented tokens stay the same from release to release; selectors, class names and the page structure can change. If it hides the app, open agaric://settings/safe-mode to turn it off.',
  'settings.customCssTextLabel': 'Custom CSS stylesheet',
  'settings.customCssDocs': 'Token reference',

  // Translators: Settings › Appearance (computers only): Zoom dropdown that scales the whole app;
  // label and description. Its options are percentages.
  'settings.zoomLabel': 'Zoom',
  'settings.zoomHelp': 'Scales the whole interface: sidebar, menus, dialogs and notes.',
  // Translators: The message the zoom keys leave: the level as a percentage, and its button back
  // to 100%.
  'settings.zoomLevel': 'Zoom {{level}}',
  'settings.zoomReset': 'Reset',

  // Translators: Settings › Appearance: Animations dropdown: label, description, options.
  // "System" follows the device's reduced-motion setting; "Full", "Fast", "Off" are speeds.
  'settings.motionLabel': 'Animations',
  'settings.motionHelp':
    'System follows your device’s reduced-motion setting, Fast is quicker, and Off stops animations.',
  'settings.motionSystem': 'System',
  'settings.motionFull': 'Full',
  'settings.motionFast': 'Fast',
  'settings.motionOff': 'Off',

  // Translators: Settings › Appearance: "Tooltip delay" dropdown (how long to hover before a hint
  // bubble appears): label, description, options. "Default" = the standard delay.
  'settings.tooltipDelayLabel': 'Tooltip delay',
  'settings.tooltipDelayHelp': 'How long to point at a button before its hint shows.',
  'settings.tooltipDelayInstant': 'Instant',
  'settings.tooltipDelayFast': 'Fast',
  'settings.tooltipDelayDefault': 'Default',

  // Translators: Settings tab name (side rail; keep short): keyboard shortcuts.
  'settings.tabKeyboard': 'Keyboard',

  // Translators: Settings › Keyboard, first row: the system-wide Quick capture key combination
  // (works from any app). Label, description (the combination shows beside it), the description on
  // Wayland (a Linux display system, a name to keep), edit button, and the error toast when the
  // system refuses the combination.
  'settings.quickCapture.label': 'Quick capture (system-wide)',
  'settings.quickCapture.description':
    "Press this key combination from anywhere to drop a line into today's journal.",
  'settings.quickCapture.descriptionWayland':
    "Press this key combination to drop a line into today's journal. On Wayland it works only while Agaric is in front.",
  'settings.quickCapture.editButton': 'Edit shortcut',
  'settings.quickCapture.saveFailed':
    "Couldn't register shortcut. It may conflict with another app.",
  // Translators: under the field, when the pressed key is one the system cannot hand over from
  // other apps, such as a symbol or an accented letter.
  'settings.quickCapture.keyRefused':
    'That key works only inside Agaric. Use a letter, a digit or an F-key.',

  // Translators: Quick capture window (small dialog that adds one line to today's journal):
  // title; the line under it, which says where the text goes (with two or more spaces it names the
  // space, {{space}}) and, where a keyboard is in use, the key that saves (<keys/> is drawn as a key
  // chip: keep the tag); screen-reader label and placeholder of the text box, the submit button (a
  // verb), and the toasts after saving, failing, or Cancel with a text (its button is Undo).
  'quickCapture.dialogTitle': 'Quick capture',
  'quickCapture.landsInJournal': "Lands in today's journal.",
  'quickCapture.landsInSpaceJournal': "Lands in today's journal in {{space}}.",
  'quickCapture.saveKey': '<keys/> saves.',
  'quickCapture.captureInputLabel': 'Quick capture content',
  'quickCapture.placeholder': "What's on your mind?",
  // Translators: Button under that field that makes the line being written a task, or a plain line
  // again; the noun.
  'quickCapture.task': 'Task',
  'quickCapture.saveButton': 'Capture',
  'quickCapture.successToast': "Captured to today's journal",
  'quickCapture.failureToast': "Couldn't save quick capture",
  // Translators: heading of a warning after a capture; the lines that were kept follow it.
  'quickCapture.keptAsText': 'Some of the note was kept as text',
  'quickCapture.discarded': 'Note discarded',
  // Translators: Error toast when an agaric://capture link (an address that opens Quick capture
  // with some text) carries more text than fits.
  'quickCapture.linkTooLong':
    "The link's text is longer than a block can hold, so Quick Capture did not open.",

  // Translators: Settings tab names (side rail; keep short). "About" = app version, updates and
  // bug report; "Tasks & reminders" = notifications for tasks that are due.
  'settings.tabHelp': 'About',
  'settings.tabNotifications': 'Tasks & reminders',

  // Translators: Settings › Tasks & reminders: intro text, the "Remind me about due tasks" switch
  // row, and the "Reminder time" row (a time-of-day input); each a label and its description.
  'notifications.description': 'Agaric tells you on the day a task is due.',
  'notifications.enableLabel': 'Remind me about due tasks',
  'notifications.enableDescription':
    'Announces each open task once, on the day it is due, while Agaric runs on this device.',
  'notifications.enableDescriptionAndroid':
    'Announces each open task once, on the day it is due, even while Agaric is closed.',
  'notifications.enableInfoAndroid':
    'Android may deliver a reminder up to an hour late, and later in battery saver. Changes made on another device count after Agaric has been opened here.',
  // Translators: One line under that switch, while it is on and closing the window quits Agaric,
  // with a link that turns on "Keep running when I close the window".
  'notifications.stopOnClose': 'Reminders stop when you close Agaric.',
  'notifications.keepRunning': 'Keep running',
  'notifications.reminderTimeLabel': 'Reminder time',
  'notifications.reminderTimeDescription':
    'When a task due today is announced; opening Agaric later that day still announces it once.',

  // Translators: Tasks & reminders tab: shown above its rows with a Retry button, and an
  // error toast.
  'notifications.settingsLoadFailed': 'Could not load reminder settings',
  'notifications.settingsSaveFailed': 'Could not save reminder settings',

  // Translators: Settings › Tasks & reminders: name of the row with the test notification and, on Android,
  // the request for the system's permission to show notifications, with the toasts after asking.
  'notifications.permissionLabel': 'Check notifications',
  'notifications.permissionDescription':
    'Android asks once whether Agaric may send you notifications.',
  'notifications.requestPermissionButton': 'Request permission',
  'notifications.permissionGranted': 'Notification permission granted',
  'notifications.permissionDenied': 'Notification permission was not granted',

  // Translators: Settings › Tasks & reminders: test button,
  // the test notification itself (title and body, shown by the operating system), and toasts.
  'notifications.sendTestButton': 'Send test notification',
  'notifications.testTitle': 'Agaric test notification',
  'notifications.testBody': 'If you can see this, notifications are working.',
  'notifications.testSent': 'Test notification sent',
  'notifications.testFailed': 'Could not send the test notification',

  // Translators: A task reminder, shown by the operating system: the body under the task's text,
  // and the name Android lists the reminders under in the system's notification settings.
  'notifications.reminderDueToday': 'Due today',
  'notifications.reminderChannelName': 'Reminders',

  // Translators: "Report a bug" dialog (opened from Settings › About or a crash screen): title
  // and subtitle. It prepares an issue on GitHub (the code-hosting website; keep the name).
  'bugReport.title': 'Report a bug',
  'bugReport.description':
    'Your report is never sent automatically. Review what will be shared, optionally attach logs, then open a prefilled GitHub issue.',

  // Translators: Bug report dialog form: the title and description fields (label and
  // placeholder each), then two switches with a hint under each. ZIP = a compressed archive.
  'bugReport.fieldTitleLabel': 'Short title',
  'bugReport.fieldTitlePlaceholder': 'e.g. Editor crashes when I press Ctrl+Z',
  'bugReport.fieldDescriptionLabel': 'What went wrong?',
  'bugReport.fieldDescriptionPlaceholder':
    'What were you doing? What did you expect? What happened instead?',
  'bugReport.includeLogsLabel': 'Include diagnostic logs',
  'bugReport.includeLogsHint':
    'Saves a ZIP to your Downloads folder that you can attach to the GitHub issue.',
  'bugReport.redactLabel': 'Redact file paths and device ID',
  'bugReport.redactHint':
    'Replaces your home directory with ~ and blanks the device ID in every log line.',

  // Translators: Bug report dialog: error inside the log-preview window when a log cannot be read.
  'bugReport.previewError': 'Failed to read log for preview',
  // Translators: Note under the "Preview" heading of the report text.
  'bugReport.previewHint': 'This is exactly what will be placed in the GitHub issue body.',
  // Translators: Screen-reader label of the eye button on each log file; {{filename}} = a log
  // file name like "agaric.log".
  'bugReport.previewLabel': 'Preview {{filename}}',
  // Translators: Log-preview window: loading text; the "Preview" heading (also that window's
  // title); notice that only the start of the log is shown ({{shown}}, {{total}} = sizes like "94 KB").
  'bugReport.previewLoading': 'Loading preview…',
  'bugReport.previewTitle': 'Preview',
  'bugReport.previewTruncated': 'Showing first {{shown}} of {{total}}…',

  // Translators: Bug report dialog: list of log files to attach: heading and empty message.
  'bugReport.logsListTitle': 'Log files included in the ZIP',
  'bugReport.logsListEmpty': 'No log files to include.',

  // Translators: Bug report dialog: required checkbox before the report can be sent.
  'bugReport.confirmCheckbox': "I've reviewed what will be shared",

  // Translators: Log-preview window: link buttons that expand the shortened log, or shorten it.
  'bugReport.viewFullLog': 'View full log',
  'bugReport.collapseLog': 'Show less',

  // Translators: Bug report dialog buttons. "Download zip" saves the logs.
  'bugReport.cancel': 'Cancel',
  'bugReport.copy': 'Copy report',
  'bugReport.copied': 'Report copied to clipboard',
  'bugReport.copyFailed': 'Failed to copy report',
  'bugReport.openIssue': 'Open in GitHub',
  'bugReport.downloadZip': 'Download zip',

  // Translators: Bug report dialog: hint under the log list, and the toasts after saving the ZIP
  // or opening the issue; {{fileName}} = e.g. "agaric-bug-report-2026-06-17.zip".
  'bugReport.zipDownloadHint':
    'Saves {{fileName}} to your Downloads folder. Drag it into the GitHub issue once it opens.',
  'bugReport.zipDownloaded':
    'Saved {{fileName}} to Downloads. Now open the GitHub issue and attach it.',
  'bugReport.submitted': 'GitHub is opening. Send your report there.',

  // Translators: Bug report dialog: error toasts. "Copy report" is the dialog's button of that
  // name.
  'bugReport.loadMetadataFailed': 'Failed to collect bug-report metadata',
  'bugReport.readLogsFailed': 'Failed to read logs',
  'bugReport.buildZipFailed': 'Failed to build ZIP',
  // Surfaced when openUrl resolves false (the Tauri opener errored AND
  // window.open was popup-blocked / returned null). The dialog stays open so
  // the user can retry or copy the issue URL from the clipboard fallback.
  'bugReport.browserOpenFailed':
    "Couldn't open your browser. The issue URL has been copied to the clipboard — paste it into your browser to open the GitHub issue.",
  'bugReport.browserOpenFailedNoClipboard':
    "Couldn't open your browser, and the URL couldn't be copied to the clipboard. Use the Copy report button and open GitHub manually.",

  // Translators: Button on the crash screen shown when part of the app fails; opens the bug
  // report dialog.
  'bugReport.reportCrashTitle': 'Report this crash',

  // Translators: Settings tab name (side rail; keep short): letting AI assistant apps on this
  // computer read or edit your notes.
  'settings.tabAgentAccess': 'Agent access',

  // Translators: Settings › Agent access: intro text. "Agents" = AI assistant apps; Claude
  // Desktop, Cursor and Continue are product names; a "socket" is a local connection point.
  'agentAccess.description':
    'Let agents on this computer (Claude Desktop, Cursor, Continue, …) connect over a local socket. Off by default.',

  // Translators: Error shown in the Agent access tab. MCP (Model Context Protocol) is a technical
  // name; keep it.
  'agentAccess.loadFailed': 'Failed to load MCP status',

  // Translators: Agent access: main on/off switch (label and description) and the toasts after
  // switching. "Agents list" is the Agents section further down the tab.
  'agentAccess.toggleLabel': 'Let agents connect',
  'agentAccess.toggleDescription':
    'Each agent connects with its own token, from the Agents list, and gets only the access and spaces you gave it. A client without one is refused.',
  'agentAccess.toggleOnSuccess': 'Agent access enabled',
  'agentAccess.toggleOffSuccess': 'Agent access disabled',
  'agentAccess.toggleFailed': 'Failed to toggle agent access',

  // Translators: Agent access: notice under the switch while it is on but the app could not open its
  // socket, whose path is shown below the notice.
  'agentAccess.notListening':
    "Agents can't connect right now: Agaric couldn't open the socket below. Turn the switch off and on again, or restart Agaric.",

  // Translators: Agent access: notice when another copy of the agaric-mcp program, which the app
  // did not put there, may shadow the app's own; agaric-mcp is a program name, keep it. {{path}} is a
  // file path.
  'agentAccess.foreignPathBridge':
    'Another agaric-mcp is on your PATH at {{path}}, so scripts and agents may run it instead of this app’s. Remove it and restart Agaric to put the current one there.',

  // Translators: Agent access: field showing the socket file path, its copy button (tooltip and
  // screen-reader label), and toasts after copying; "Claude Desktop" is a product name.
  'agentAccess.socketPathLabel': 'Socket path',
  'agentAccess.socketPathCopied': 'Socket path copied',
  'agentAccess.copySocketPathLabel': 'Copy socket path',
  'agentAccess.copyFailed': 'Failed to copy to clipboard',
  'agentAccess.claudeConfigCopied': 'Claude Desktop config copied',

  // Translators: Agent access: "Recent activity" log of what agents did: heading (also its
  // screen-reader name) and empty message.
  'agentAccess.activityLabel': 'Recent activity',
  'agentAccess.activityEmpty':
    'No agent activity yet. When an agent connects, tool calls appear here.',

  // Translators: Agent access: "Connections" section: heading, how many agents are connected now
  // (None / one / {{count}} = 2 or more), the "Disconnect all" button and its toasts.
  'agentAccess.killSwitchLabel': 'Connections',
  'agentAccess.killSwitchDescriptionNone': 'No active connections.',
  'agentAccess.killSwitchDescription_one': '1 active connection.',
  'agentAccess.killSwitchDescription_other': '{{count}} active connections.',
  'agentAccess.killSwitchButton': 'Disconnect all',
  'agentAccess.disconnectSuccess': 'Disconnected all active sessions',
  'agentAccess.disconnectFailed': 'Failed to disconnect sessions',

  // Translators: Recent activity: undo button on one agent action: screen-reader label, tooltip,
  // the short text shown beside its icon on touch screens, and the toasts after undoing.
  'agentAccess.undoAgentOp.ariaLabel': 'Undo this agent action',
  'agentAccess.undoAgentOp.tooltip': 'Undo this agent action',
  'agentAccess.undoAgentOp.buttonText': 'Undo',
  'agentAccess.undoAgentOp.success': 'Agent action undone',
  'agentAccess.undoAgentOp.failed': 'Could not undo agent action',
  'agentAccess.undoAgentOp.nonReversible': 'This agent action cannot be undone',

  // Translators: Recent activity: header of one agent session (one connection's run of actions)
  // with its count and a "Revert session" button (undo all of them), then the confirmation
  // dialog and toasts. {{count}} = number of actions; _one / _other are singular and plural.
  'agentAccess.revertSession.button': 'Revert session',
  'agentAccess.revertSession.headerLabel_one': '{{count}} agent action',
  'agentAccess.revertSession.headerLabel_other': '{{count}} agent actions',
  'agentAccess.revertSession.buttonAriaLabel_one': 'Revert this agent session ({{count}} action)',
  'agentAccess.revertSession.buttonAriaLabel_other':
    'Revert this agent session ({{count}} actions)',
  'agentAccess.revertSession.confirmTitle_one': "Revert this session's {{count}} action?",
  'agentAccess.revertSession.confirmTitle_other': "Revert this session's {{count}} actions?",
  'agentAccess.revertSession.confirmAction': 'Revert session',
  'agentAccess.revertSession.success_one': 'Session reverted ({{count}} action)',
  'agentAccess.revertSession.success_other': 'Session reverted ({{count}} actions)',
  'agentAccess.revertSession.failed': 'Could not revert session',
  'agentAccess.revertSession.nonReversible': 'One or more actions in this session cannot be undone',

  // Translators: Agent access: "Agents" section, one row per AI app given its own access key
  // ("token"): heading, description, load error, "Add agent" button, and empty state.
  // agaric-ro and agaric-rw are literal entry names in an app's config; keep them.
  'agentAccess.agents.title': 'Agents',
  'agentAccess.agents.description':
    'Each agent has its own token, access and spaces. Give each client its own agent.',
  'agentAccess.agents.loadFailed': 'Failed to load agents',
  'agentAccess.agents.add': 'Add agent',
  'agentAccess.agents.empty': 'No agents yet',
  'agentAccess.agents.emptyDescription':
    'Add one agent per client, then copy its config into that client. If the client still has agaric-ro and agaric-rw entries, remove them.',

  // Translators: Agent row details: access badge (also the options of the Access toggle in the
  // Add agent dialog), which spaces it may use, and when it was last used ({{when}} = a
  // relative time like "5m ago" or "just now").
  'agentAccess.agents.modeReadOnly': 'Read only',
  'agentAccess.agents.modeReadWrite': 'Read and write',
  'agentAccess.agents.allSpaces': 'All spaces',
  // Translators: Every space this agent was given has since been deleted.
  'agentAccess.agents.noSpacesLeft': 'No spaces left',
  'agentAccess.agents.lastUsed': 'Last used {{when}}',
  'agentAccess.agents.neverUsed': 'Never used',

  // Translators: Agent row buttons: copy the setup for the Claude Desktop app or the Claude Code
  // command (product names), and revoke (tooltip, also the confirm button); {{name}} = the
  // agent's name. Then the revoke confirmation dialog and its toasts.
  'agentAccess.agents.copyDesktopButton': 'Copy Claude Desktop config',
  'agentAccess.agents.copyDesktopAria': 'Copy Claude Desktop config for {{name}}',
  'agentAccess.agents.copyCodeButton': 'Copy Claude Code command',
  'agentAccess.agents.copyCodeAria': 'Copy Claude Code command for {{name}}',
  'agentAccess.agents.codeCommandCopied': 'Claude Code command copied',
  'agentAccess.agents.revoke': 'Revoke',
  'agentAccess.agents.revokeAria': 'Revoke {{name}}',
  'agentAccess.agents.revokeTitle': 'Revoke {{name}}?',
  'agentAccess.agents.revokeDescription':
    "{{name}}'s token stops working. To give a client access again, add a new agent and copy its config.",
  'agentAccess.agents.revokeSuccess': 'Agent revoked',
  'agentAccess.agents.revokeFailed': "Couldn't revoke the agent",

  // Translators: "Add agent" dialog: title, subtitle, Name field (the placeholder is an example
  // product name; keep it), Access toggle and its note, space checkboxes, buttons ("Add" =
  // submit), toasts and inline errors ({{name}} = the typed agent name).
  'agentAccess.agents.createTitle': 'Add agent',
  'agentAccess.agents.createDescription':
    'Choose what the agent may do and which spaces it may use. You can copy its config once it is added.',
  'agentAccess.agents.nameLabel': 'Name',
  'agentAccess.agents.namePlaceholder': 'Claude Desktop',
  'agentAccess.agents.modeLabel': 'Access',
  'agentAccess.agents.readOnlyNote':
    'A read-only agent changes nothing, except that opening a journal day within a year of today may create that page.',
  'agentAccess.agents.allSpacesCheckbox': 'All spaces, including new ones',
  'agentAccess.agents.spacesLegend': 'Spaces',
  'agentAccess.agents.cancel': 'Cancel',
  'agentAccess.agents.create': 'Add',
  'agentAccess.agents.created': 'Agent added',
  'agentAccess.agents.createFailed': "Couldn't add the agent",
  'agentAccess.agents.duplicateName': 'An agent named {{name}} already exists',
  'agentAccess.agents.invalidName':
    'Use a name of up to 128 characters, without control characters',

  // Translators: Settings tab name (side rail; keep short), in the Integrations group: connecting
  // GitHub and GitLab (product names) so links to their issues show their state.
  'settings.tabIntegrations': 'GitHub & GitLab',

  // Translators: Settings › GitHub & GitLab: intro at the top of the tab, and the error when its
  // settings fail to load. A "token" is an access key the user creates on GitHub or GitLab;
  // "synced" = copied to the user's other devices. Pull requests (GitHub) and merge requests
  // (GitLab) are the two products' names for proposed code changes.
  'integrations.description':
    'Shows the state of GitHub and GitLab issues and pull requests next to their links; tokens stay on this device.',
  'integrations.loadFailed': "Couldn't load your GitHub and GitLab connections",

  // Translators: Card headings in the GitHub & GitLab tab: product names, kept in every language.
  'integrations.github.title': 'GitHub',
  'integrations.gitlab.title': 'GitLab',

  // Translators: Both cards: the token field's label, the line once connected ({{account}} = the
  // user name the token belongs to, shown after "@"; the second line when the service named
  // none), and the Cancel button of the form that replaces a token.
  'integrations.tokenLabel': 'Access token',
  'integrations.connectedAs': 'Connected as @{{account}}',
  'integrations.connectedWithToken': 'Connected with a token',
  'integrations.cancel': 'Cancel',

  // Translators: GitHub card: help under the heading ("fine-grained token" is GitHub's name for a
  // kind of token; "Projects" is a GitHub feature and "In progress" a status in it, as GitHub
  // shows them), the Connect button, Replace token (opens the token form again) and its Save
  // button, and Disconnect with its confirmation dialog and toasts.
  'integrations.github.description':
    'A fine-grained token with read access to your repositories is enough; "In progress" also needs read access to Projects.',
  'integrations.github.connect': 'Connect',
  'integrations.github.replaceToken': 'Replace token',
  'integrations.github.saveToken': 'Save token',
  'integrations.github.disconnect': 'Disconnect',
  'integrations.github.disconnectTitle': 'Disconnect GitHub?',
  'integrations.github.disconnectDescription':
    'Agaric forgets the token on this device and stops showing the state of GitHub links. The token keeps working on GitHub until you delete it there.',
  'integrations.github.disconnected': 'GitHub disconnected',
  'integrations.github.disconnectFailed': "Couldn't disconnect GitHub",

  // Translators: GitLab card: help under the heading ("self-hosted" = a GitLab server a company or
  // the user runs; "public projects" = ones anyone can see without signing in), and the list of
  // added servers: its empty state and the line under a server added without a token.
  'integrations.gitlab.description':
    'Add gitlab.com or your own server; without a token, only public projects show their state.',
  'integrations.gitlab.empty': 'No GitLab servers yet',
  'integrations.gitlab.emptyDescription':
    'Add one below to see the state of its issues and merge requests.',
  'integrations.gitlab.publicOnly': 'Public projects only, no token',

  // Translators: GitLab server row: remove button (tooltip, also the confirm button; screen-reader
  // label), its confirmation dialog and toasts. {{host}} = the server's address, e.g. gitlab.com.
  'integrations.gitlab.remove': 'Remove',
  'integrations.gitlab.removeAria': 'Remove {{host}}',
  'integrations.gitlab.removeTitle': 'Remove {{host}}?',
  'integrations.gitlab.removeDescription':
    'Agaric forgets {{host}} and its token on this device and stops showing the state of its links.',
  'integrations.gitlab.removed': '{{host}} removed',
  'integrations.gitlab.removeFailed': "Couldn't remove {{host}}",

  // Translators: GitLab card: the "Add server" form: heading (also its submit button), the server
  // address field, the optional token field, and the hint under the form.
  'integrations.gitlab.addServer': 'Add server',
  'integrations.gitlab.hostLabel': 'Server address',
  'integrations.gitlab.tokenLabel': 'Access token (optional)',
  'integrations.gitlab.resaveHint':
    'To add or replace the token of a server in the list, add it again.',

  // Translators: Group headings in the Settings side rail (and in the phone's list of
  // sections), each above several tabs.
  // Grouped tab navigation. Shallow sections lower the altitude of
  // experimental/niche tabs so they no longer sit as flat peers of the core
  // ones (and remove the horizontal-overflow wheel workaround).
  'settings.groupWorkspace': 'Workspace',
  'settings.groupIntegrations': 'Integrations',
  'settings.groupData': 'Data & sync',
  'settings.groupHelp': 'Help',
  // Translators: On a phone, the arrow button beside a Settings section's title that returns to
  // the list of every section. Screen-reader label and tooltip.
  'settings.backToSections': 'Back to all settings',

  // Translators: Settings › General: "View at startup" dropdown, its help line, and its options:
  // restore the view the app was closed on, or open the journal on today as a day, the continuous
  // stream of days, or the agenda (labelled by `journal.agendaTab`).
  'settings.startupViewLabel': 'View at startup',
  'settings.startupViewHelp': 'What Agaric shows when it starts on this device.',
  'settings.journalHeading': 'Journal',
  'settings.moreAbout': 'More about “{{setting}}”',
  'settings.startupViewLast': 'Where I left off',
  'settings.startupViewToday': "Today's journal",
  'settings.startupViewStream': 'Journal stream',

  // Translators: Settings › General: "Week starts on" dropdown and its two options.
  'settings.weekStartLabel': 'Week starts on',
  'settings.weekStartMonday': 'Monday',
  'settings.weekStartSunday': 'Sunday',

  // Translators: Settings › General: "Journal template" row: a dropdown of the space's template
  // pages (or None) that a new journal day is copied from, an Open button for the one set, and a
  // button that creates a new journal template page.
  'settings.journalTemplateLabel': 'Journal template',
  'settings.journalTemplateHelp': 'A new day in this space starts as a copy of this page.',
  'settings.journalTemplateNone': 'None',
  'settings.journalTemplateOpen': 'Open',
  // Translators: Settings › General: "Journal date format" dropdown. Each option shows a pattern
  // and an example; the order of the parts is fixed (only month and weekday names follow the
  // app language), so keep that order.
  'settings.journalDateFormatLabel': 'Journal date format',
  'settings.journalDateFormatHelp':
    'How journal titles are shown; changing it never touches your pages.',
  'settings.journalDateFormatLocale': 'Localized (e.g. Wed, Jun 17 2026)',
  'settings.journalDateFormatIso': 'YYYY-MM-DD (e.g. 2026-06-17)',
  'settings.journalDateFormatLong': 'Month D, YYYY (e.g. June 17, 2026)',
  'settings.journalDateFormatSlash': 'DD/MM/YYYY (e.g. 17/06/2026)',
  'settings.journalDateFormatWeekday': 'Ddd, Mmm D (e.g. Wed, Jun 17)',
  // Translators: Settings › General: two switches for the journal's Stream view.
  'settings.streamHideEmptyDaysLabel': 'Hide empty days in the stream',
  'settings.streamHideEmptyDaysHelp':
    'The stream skips the days with no journal page; today always shows.',
  'settings.streamDayHeadersLabel': 'Stream: day headers',
  'settings.streamDayHeadersHelp':
    'Open each day of the journal stream with a large date header and a line under it.',

  // Translators: Settings: the search field above the sections (placeholder and screen-reader
  // label; keep it short, the field is narrow), and the line shown when nothing matches;
  // {{query}} is the text typed.
  'settings.search.label': 'Find a setting',
  'settings.search.empty': 'No setting called “{{query}}”.',

  // Translators: Never shown: the everyday words that find a setting in that search field,
  // separated by spaces. The key's last part names the setting. Do not translate word by word:
  // write what a person would type to find it, leaving out words already in the setting's name.
  'settings.search.language': 'locale translation',
  'settings.search.startup': 'start launch boot login autostart startup',
  'settings.search.keepRunning': 'tray quit close exit background',
  'settings.search.weekStart': 'calendar first day sunday monday',
  'settings.search.theme': 'dark light night mode colors colours background look appearance',
  'settings.search.fontSize': 'font letters bigger smaller larger zoom size accessibility',
  'settings.search.look':
    'mushroom cream paper picture style skin red green forest glow appearance',
  'settings.search.accent': 'highlight tint buttons links',
  'settings.search.noteFont': 'font serif lettering',
  'settings.search.codeFont': 'font monospace programming lettering',
  'settings.search.zoom': 'scale size bigger smaller larger accessibility',
  'settings.search.motion': 'movement effects transitions motion reduce animation accessibility',
  'settings.search.tooltipDelay': 'hover hints',
  'settings.search.customCss': 'style stylesheet',
  'settings.search.editMode': 'page mode document',
  'settings.search.revealMarkdown': 'formatting marks source',
  'settings.search.externalImage': 'pictures photos privacy',
  'settings.search.keyboard': 'shortcuts hotkeys keys bindings reset defaults keyboard keybinding',
  'settings.search.notifications': 'notifications alerts permission',
  'settings.search.spaces': 'workspaces',
  'settings.search.properties': 'fields metadata property',
  'settings.search.agent': 'AI assistant Claude MCP',
  'settings.search.integrations': 'token issues pull requests password key API login',
  'settings.search.sync': 'pair phone computer wifi cloud offline QR device',
  'settings.search.internetRelay': 'relay remote online',
  'settings.search.localAddress': 'IP port network',
  'settings.search.import': 'import',
  'settings.search.export': 'export download zip',
  'settings.search.mirror': 'mirror markdown files',
  'settings.search.mirrorFolder': 'mirror markdown files read changes back ask copy attachments',
  'settings.search.snapshot': 'backup copy restore storage data database',
  'settings.search.reference': 'help keys keyboard markdown formatting guide manual cheat sheet',
  'settings.search.howTo': 'help how to tutorial learn manual documentation examples',
  'settings.search.reportBug': 'feedback problem error crash',
  'settings.search.welcomeTour': 'help introduction tutorial tour',
  'settings.search.updates': 'version upgrade release',
  'settings.search.status': 'integrity check repair problems',
}
