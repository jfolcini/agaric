# Session 5129 — the Android checks follow the phone's bottom bar

`android-launch-smoke.yml` was red on two scripts that looked for things where they no longer are. The app was right both times; the lane had not run since #7605 and #7609 merged.

- **`android-e2e-safe-area.mjs`** found no *Quick capture* button. The welcome's *Start writing* puts the caret in the first line, and the bottom bar is away while a text field has focus. The check now leaves the editor with Escape and waits for the bar.
- **`android-e2e-entry-points.mjs`** looked for *Pages* in the drawer. On a phone it is in the bottom bar.
- **`android-e2e-reminders.mjs`** ran for the first time since the task's checkbox got a new name in #7709, and passed.

Red: runs 51313606048 and 51346061002. Green, all five scripts: run 51354659184.
