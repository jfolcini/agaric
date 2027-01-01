# Session 5685 — a reminder before a swipe

#8318: a task dated just before Agaric was swiped away from the recent apps got no reminder. The alarms were handed to Android when the page became hidden, and in the recent apps it stays visible; the swipe then ends the app.

Measured on an Android 16 emulator with the three buttons: in the recent apps the page hears nothing. `visibilityState` stays `visible`, `document.hasFocus()` stays true and no DOM `blur` comes. Only the window's `tauri://blur` does, a second or two after the key, so `useAndroidReminders.ts` hands over on that too, and takes the day's alarms back on `tauri://focus`. Leaving by Home sends the blur and then hides the page, and a swipe may too, so a second hand-over in a row does nothing: it would begin by cancelling the alarms just set, in an app about to end. The review found that one.

A first fix on the DOM's `blur` passed its unit test and set no alarm on the emulator.

`scripts/android-e2e-reminders.mjs` ended the app with Home and `am kill`, which is why it never saw this. It swipes now.

Red first: without the fix the script stops at "0 reminders were set with the task open again and the app swiped away, not 1"; each part of the fix taken out reddens "sets every alarm in the recent apps, where the page stays visible", and the second hand-over let through reddens "leaves the alarms alone when a swipe hides the page".

Left: a swipe faster than `tauri://blur` still ends the app before the alarm is set.
