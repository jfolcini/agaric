# Session 5183 — a shortcut that starts the app waits for the welcome

Follow-up to #7665, by the maintainer's decision: a shortcut behind the Android icon that *starts* the app before the welcome is answered waits until the welcome is closed, then does what it was asked. A shortcut into the running app still closes the welcome for that start.

Before, the shortcut ran before the lazy welcome had mounted, so its close event reached nobody: *New note* opened Quick Capture over the welcome, *Search* opened its sheet under it.

`WelcomeModal` now says when it has closed (`WELCOME_CLOSED_EVENT`), and `useAndroidShareTarget` keeps the starting shortcut until then. It keeps the action itself rather than leaving it on the native side, where coming back to the app would read it as a new shortcut. StrictMode runs the effect twice, so the second run must not replace the kept action with nothing.

Trap: a sheet opened as the welcome closes loses the focus to three others: the caret *Start writing* puts in today, the one the welcome gives back after its closing animation, and `App`'s focus on the main content after a view change (*Bring in my notes*, *Connect my other device*, the example page). All three now leave it alone while an overlay is open. *New note* hid this, as Quick Capture's focus trap takes the focus back; the search sheet moves the focus itself, before its trap is set.

Red on `main`'s two source files:

- `npx vitest run src/hooks/__tests__/useAndroidShareTarget.test.tsx src/components/pages/__tests__/WelcomeModal.test.tsx`: "a shortcut that started the app opens once, when the welcome has closed" (the search sheet is open at once), "Escape closes it for good, and says that it closed" (0 calls), "leaves the focus in a sheet that opened as the welcome closed" (no sheet: nothing says it closed), "opens nothing once unmounted". With the event in place, taking away either `isOverlayOpen()` check reds the last one alone.
- `npx playwright test e2e/android-phone.spec.ts -g "that starts the app opens once"`: *New note* fails on Quick Capture already open, *Search* on *Start writing* never having the focus. With only `App`'s check taken away, *Search* with *Bring in my notes* fails on the search field not having the focus.

Each changed line was broken once and seen red. Ran: `just check-fe`, and the Playwright specs that name the welcome, the search sheet or Quick Capture (the whole lane is CI's). Not run on a phone: the check is on #6513.
