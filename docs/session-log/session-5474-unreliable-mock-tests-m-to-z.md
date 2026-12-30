# Session 5474 — the unreliable tests of the mock lane, m to z

Asked: every unreliable test of the mock lane whose spec begins with m to z made reliable, the app fixed where it is at fault. The slow ones are a second PR.

## Found and fixed

- **`onboarding-first-run`, *letters typed while the welcome fades away are the first of today's block*: the app was at fault.** Red 1 time in 3 with the processor busy, "ear diary" for "Dear diary". The welcome kept the letters for the line only once its close had rendered and a timer had run, so a letter pressed before that went to the closing window. With the browser slowed six times (`Emulation.setCPUThrottlingRate`) it lost one to five letters in 9 starts of 9, and none in 9 of 9 after the fix. The keeping starts in the event that closes the welcome now, and ends at once where no line comes: over a view that is not the journal and holds no block that had the caret. The test is unchanged: 60 of 60 with the processor busy.

## Red on GitHub this month, and why nothing here changes them

- `theme-overlay` (×5), `space-switcher`, `phone-toolbar` *Format*, `phone-touch-targets`, `print-page` (the link's address): each was red on one branch, on what that branch changed, and corrected there.
- `print-page` (rows opened during the wait), `settings-appearance` (light and dark), `recents-row-hides` (outside click), `page-editor-polish`: `main` has the fix already.

## Trap

- `waitFor` in the unit tests waits 8 s, longer than the 5 s after which kept letters go back to the app by themselves, so a test that they stop at once needs a shorter limit or it passes without the code.

## Red first

`just falsify src/components/pages/WelcomeModal.tsx` with `keepKeys()` taken out of each of the three ways to close, put into the way to Settings, and with the letters given back never or always: the unit test for each goes red.
