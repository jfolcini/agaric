# Session 4720 — e2e coverage of the Settings controls, preferences to agents

Issue #7343 asked for e2e coverage of every control a user can operate. This session took the settings area. The area report listed about 130 non-covered rows, so the work is split into two PRs by user flow. This one covers Appearance, General, Editor, Keyboard validation, Tasks & reminders, GitHub & GitLab, Spaces and the switcher, Agent access, the Templates view, the bug-report dialog, the boot gate and the phone About link. The Data tab, Sync & devices and Properties go in session 4721.

## Rows dropped or skipped

- The Keyboard tab's Reset all (with its dialog), Enter, Escape and Cancel, and the Alt+N space hotkeys: the shortcuts session owns them (the orchestrator moved them; `keyboard-customization.spec.ts` is shortcuts' file). Only binding validation stayed here.
- Zoom options, Custom CSS Token reference, Android Back, Quick capture Cancel, the template info popovers and the bug-report log preview: L rows the area report recommends skipping, for its stated reasons.

## Premises corrected

- The Emoji picker switch gates only the inline `:` picker and the `:joy:` auto-replace (`isEmojiPickerEnabled` is read only in `src/editor/extensions/emoji-picker.ts`); `/emoji` and the toolbar button open the picker whatever it says. The test asserts the `:` path.
- The bug report's title never reaches the preview (`formatReportBody` takes none), only the issue URL, which is where it is asserted. The Redact switch never changes the preview either; it redacts the logs and the ZIP's `metadata.json`, so the test reads the ZIP.
- Templates' remove button is named "Remove template status from <name>".
- The mock rejects every `plugin:notification|*` command, but the plugin's `isPermissionGranted()` reads `Notification.permission` first, so `test.use({ permissions: ['notifications'] })` reaches Request permission and Send test with no mock change.

## Tests and the mutation that turned each red

Each mutation ran as one command with a backup and a trap restore, on the lane the test runs in.

- Theme (every option, System both ways, kept): `selectToTheme` mapping `system` to `light`; Dracula applying only `dark`.
- Note text size: the handler turning large into medium; `useFontSize` always applying medium.
- Animations: System setting `--motion-scale` 1; `MOTION_SCALE.fast` set to 1.
- Tooltip delay: Instant set to 150 ms; Default set to 150 ms.
- Week start and date formats: the `locale` format returning ISO; Monday storing 0.
- Journal template None: `pick()` skipping the unflag; the mock's journal-template copy keyed on `template` (shows the empty-day check can fail).
- New journal template: `create()` keeping the old flag; the `template` flag not set.
- Language System: `system` mapped to `es`.
- Emoji switch: `isEmojiPickerEnabled` always true.
- Image Load and allowlist Remove: `addHost` dropped in `GatedImage`; the chip's `onRemove` a no-op.
- Keyboard validation: `saveEdit`'s validation removed; Save's `disabled` ignoring the inline error.
- Request permission and Send test notification: each `onClick` a no-op.
- GitHub Replace token: `onCancel` and `onSaved` each a no-op. GitLab self-hosted: the token dropped from `save`.
- Spaces create form: the swatch, Escape, Enter, blank-name `disabled` and Cancel each broken in turn. Delete Cancel: the dialog deleting on close. Single-space hint: `CREATE_SENTINEL` dropped. Phone sheet: a row tap picking the current space; the hint only closing the sheet.
- Agent grant: all space ids sent; mode accepting only read-write; Cancel submitting; the All-spaces checkbox stuck on. Agent Undo: `revertOps` removed. Copy socket path: a truncated path.
- Templates (bridge): the template flag key, the title-taken check, the search filter, the remove's `deleteProperty`, Cancel removing, and remove deleting the page, each broken.
- Bug report: Save enabled without the review box; the URL's title emptied; the description's `onChange` a no-op; Cancel a no-op; Redact forced on for the ZIP.
- Boot gate: Show details stuck open; Copy diagnostics writing only the error; Retry not booting.
- Phone About: the releases URL altered.

## Checks

- The changed specs on the mock and the three bridge-listed specs on the bridge (`AGARIC_E2E_BRIDGE` set to a bridge built from unmodified main).
- `npm run typecheck`, `oxlint e2e/`, `oxfmt --check` and `node --test scripts/e2e-related.test.mjs`.
- No app code changed; no defect found.
