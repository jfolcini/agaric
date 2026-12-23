# Session 5053 — Android: reminders with Agaric closed

Last of three PRs for #7613. On screen, the minute tick announces the due tasks as before. Off screen, Android's `AlarmManager` does: `useAndroidReminders` cancels the waiting alarms each time the app starts, comes to the screen or leaves it, asks `hand_over_reminders` for the ones to set, and sets them through the notification plugin's `batch`. The desktop runs the tick alone.

Where it differs from the issue:

- **One command, not two.** The numbers of the cancelled alarms go in with the question for the new ones, so taking back and handing over are one round.
- **The ledger rows are written before the alarms are set, not after.** A failure between the two loses a reminder, as a failed dispatch of the tick already does; the other order could announce it twice.
- **A task due today is handed over only when Agaric leaves the screen.** With its alarm set while Agaric is open, a task finished there would still ring.
- **An alarm Android was late with is announced at once when Agaric opens.** Android may ring up to an hour late, and cancelling such an alarm would lose it.
- **A settings change triggers nothing.** It is made on screen, and leaving the screen always follows.

Facts from the plugin's source (2.8.1), which its documentation does not give:

- Only `batch` stores what it schedules. An alarm that is not stored is gone after a restart and cannot be listed.
- It stores the payload's `sourceJson`, which the caller has to supply.
- An alarm that has rung leaves the storage, so what is pending has not rung.
- An alarm whose time passed while the phone was off rings 15 seconds after the start.
- That alarm is stored again as the `sourceJson` inside what was stored, or as `null` without one, and `pending` fails on a `null` from then on. So the payload holds itself once. A second restart before the alarm rings still leaves a `null`; the hook then cancels everything unread, and that overdue reminder is lost.

Red first:

- `scripts/android-e2e-reminders.mjs`, dispatched on the commits without the feature: `0 reminders were set after leaving the app, not 1` (run 51231109079). Green with it, after the other three scripts: run 51245878360.
- Every mutant of `hand_over`, `take_back` and `useAndroidReminders` is caught by the Rust and vitest tests. The order of taking back and announcing, and the check that reminders are on, survived the first tests; both now have one.
