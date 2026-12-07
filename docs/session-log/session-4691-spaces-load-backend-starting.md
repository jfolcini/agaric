# Session 4691 — an upgraded Android phone never retried a spaces load the backend refused

On an Android phone that had upgraded to 1.0.4, every space selector came up empty: the sidebar switcher's sheet, Settings › Spaces' Open on launch, Move to space and Copy to another space. Everything else worked. The switcher's button read "Switch space", with no space name and no dot, which is what it shows when the loaded list does not hold the current space.

## Cause

On Android the web view runs while the backend's setup is still registering its state, so the first `list_spaces` can be refused with Tauri's "state not managed". #6778 made `boot()` retry that refusal, but only for a hard failure, meaning a device with no saved space.

A device that has been used before has `currentSpaceId` persisted, so `refreshAvailableSpaces` filed the same refusal as soft. It kept the empty list, raised a single deduped "Failed to refresh spaces" toast, and recorded `ok`. Boot then went ready without a retry. After that, only a sync event refreshes the list, so on a phone with no peer the list stayed empty.

A slow start is what triggers it. 1.0.4's first launch runs migrations 0136 and 0137 on an existing vault, which is enough on a phone.

## What shipped

- **`refreshAvailableSpaces` asks again** every 100 ms for up to 5 seconds, while the refusal is "state not managed" (`listSpacesOnceBackendStarted` in `src/stores/space.ts`). This covers a fresh install and an upgraded device alike, and no toast appears for a refusal that clears.
- **`boot()`'s own retry loop is gone,** and its two tests moved to `space.test.ts`. Any other error is not retried.

## Checks

- **Not reproduced on a device:** neither Chromium phone emulation nor the Android emulator (debug x86_64 APK of 1.0.4, WebView 133) showed it. Their vaults were already migrated and small. With the emulator's animations removed (reduced motion) and the UI in Spanish, the switcher sheet and the Radix Select still listed the spaces.
- **Red first:** the new upgraded-device test failed before the fix on `expected "vi.fn()" to be called 3 times, but got 1 times`.
- **Falsification:** each test went red at the assertion predicted.
  - **Retrying every error:** "any other error is not asked again" failed on `called 1 times, but got 51 times`.
  - **`BACKEND_START_RETRIES` at 49:** the 5-second test failed on `isReady` flipping before 5 s.
- **`just check-fe`:** typecheck and oxlint are clean. The related vitest run passed 14,176 of 14,177 at load 30. The one failure was `DiffDisplay.test.tsx`'s "scrollIntoView is NOT called when target is fully visible in scrollable ancestor", which this change does not touch, and it passes alone (30 of 30).
- **`just e2e-related`:**
  - **Mock:** the 26 Playwright specs it selected passed (77 tests).
  - **Bridge:** of its 18 specs (146 tests), 19 tests first failed, all on `net::ERR_NETWORK_CHANGED`, because the host's network changed mid-run. Those 19 passed when re-run alone.
  - **WebdriverIO:** its 7 specs were left to CI.
