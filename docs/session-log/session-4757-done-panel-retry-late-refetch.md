# Session 4757 — the Done panel Retry test raced its own write's second invalidation

`journal-panels.spec.ts` › "a Done panel whose read failed says so, and Retry loads it" failed once in a 3-worker bridge run (#7338): the click on "Retry loading completed items" hit a detached element and never found it again.

## Cause

- The test made the panel re-read with `set_property`. One local write records two property changes on the frontend: the wrapper's `block:properties-changed`, and the change feed's `blocks:changed` with the `properties` domain (`DOMAIN_INVALIDATIONS` in `src/hooks/derived-caches.ts`), which the backend sends only once the background queue has settled.
- Within `DEBOUNCE_MS` (150 ms) of each other they make one `invalidationKey` bump. A late change feed makes two. The first bump's read fails and shows the alert. The second puts the panel on a new query key, and while that read is pending `keepPreviousData` shows the last loaded list in place of the alert (the failed key never held data, so the placeholder is the earlier key's). If the test has dropped `__failDoneReads__` by then, the read succeeds, the list stays, and the Retry button is gone for good.
- A user gets the same second re-read and sees the list. That is fine, so this is the test, not the product.

## Fix

The test fires one `block:properties-changed` through `emitMockEvent` instead of writing. That event is the one invalidation the test needs, and with no write there is no change feed to send a second.

The suggestion on #7338, `settleBackend` before dropping the flag, does not close it. Settle returns once the late `blocks:changed` has been sent, but its debounced bump still fires 150 ms after that.

## Red to green

Repro, local only: `test.use({ slowMaterializerMs: 1000 })` (the change feed lands late, as under CI load), plus `settleBackend` and a 400 ms pause between dropping the flag and the click, to land the late read where CI's load did. On the bridge, `--repeat-each 6 --workers 3`:

- original test: 6 failed, `locator.click` timeout on the Retry button
- settle before dropping the flag: 6 failed, same error
- the event instead of the write: 6 passed

Then, without the repro: `journal-panels.spec.ts` on the bridge, `--repeat-each 4 --workers 4` under `stress-ng --cpu 4`, 28 passed. With `retryLoad` made a no-op the test goes red on `expect(alert).toHaveCount(0)`.
