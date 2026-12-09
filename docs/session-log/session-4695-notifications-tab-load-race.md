# Session 4695 — NotificationsTab's time test waits for the load it builds on

Main's run 47720593861 (`8aec88c`) failed `src/components/settings/__tests__/NotificationsTab.test.tsx` › "a whole HH:MM time persists; an incomplete value does not" in both `vitest (1)` and `vitest-coverage`: `expected { enabled: false, time: '07:15' } to deeply equal { enabled: true, time: '07:15' }`. Main's next run passed. The test went red in two jobs of one run, so this was not a one-off; it was found by a scan of the last week's CI runs.

## Cause

`renderLoaded()` waited until `getReminderSettings` had been called, not until its result was applied. The test stores `{ enabled: true }` and then changes the time input at once. On a loaded runner the component still held its defaults at that point, so the change handler saved `{ enabled: false, time: '07:15' }`. A user cannot do this, because the input is disabled until the load turns reminders on.

## Fix

`renderLoaded()` also awaits the mocked load's promise inside `act`, so the loaded settings are applied before the test acts. The other copy of this helper, in `InternetRelaySetting.test.tsx`, is left alone. Its only test that starts from a non-default row already waits for the hydrated switch, and the component guards a toggle made before the load lands.

## Checks

With the mocked load delayed by one macrotask (`setTimeout(…, 0)`), the old helper fails exactly as CI did, and only this test. The new helper passes all 18 tests under the delay and without it.
