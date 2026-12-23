# Session 5016 — Android: shortcuts behind the icon, and Agaric in the text selection menu

First of three PRs for #7613. Holding Agaric's icon offers *New note*, *Today* and *Search*; selecting text in another app offers *Agaric*, which opens Quick capture holding it.

Both arrive the way shared text already did: `MainActivity` keeps what an intent brought, and `useAndroidShareTarget` takes it when the app has started and each time the page becomes visible. The hook now waits for the boot store, because the start can still switch the space, and *Today* sets the view of the space it runs in.

The shortcuts are set in code (`dynamicShortcuts`), named by the web layer in Agaric's language. A `shortcuts.xml` would have Android start them with `FLAG_ACTIVITY_CLEAR_TASK`, which destroys a running app and the text not saved yet. They appear after Agaric has been opened once.

An action closes the menu, and the search sheet and Quick capture an earlier one left open, or the new one opens underneath. Quick capture keeps its text when closed.

Chromium opens the on-screen keyboard for a field the page focuses only once the page has been touched. *New note* on a closed app comes before any touch, so Quick capture asks for the keyboard through the bridge (`showKeyboard`), which also gives the webview the window's focus.

The Android build rewrites the deep-link block of the tracked `AndroidManifest.xml` with trailing spaces. The whitespace hook strips them; do not commit the rewrite.

`e2e-tauri/keep-running.e2e.ts` failed once in this PR's CI: *the window never became hidden*. The first key xdotool presses in an X session makes openbox release its shortcuts and take them again, and an `Alt+F4` in between went to the page. The spec now presses *Shift* first. Under load on one machine, 2 of 16 runs failed before and none of 45 after.

Red first:

- `npx vitest run src/hooks/__tests__/useAndroidShareTarget.test.tsx` on `main`'s hook: 10 failed, 7 passed.
- `scripts/android-e2e-entry-points.mjs`, dispatched through `android-launch-smoke.yml` on the commit that has only the script: `the icon lists [], not [New note, Today, Search]` (run 51215747693). With the shortcuts, the same script then failed on `Quick capture opened without the keyboard with the app closed` (run 51217576568). Green: run 51222452422.
- `e2e/android-phone.spec.ts`: without `openPending()` at the start, *Today opens the Day view* fails on `Day`; without closing the search sheet, *the icon's shortcuts open* fails on the sheet still open. The wait for the boot store is only visible in the hook test: the mock's start does not switch the space.
