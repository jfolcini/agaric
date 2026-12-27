# Session 5394 — what sessions 5225 to 5392 keep teaching

Reflected: sessions 5225–5392

Ran the reflect skill over the sessions around 1.1.0 and archived 5201–5300. What kept coming back, and what it got:

- **Tests that take a day from a fixed UTC instant** (5280, 5289, 5333, 5358, 5382, 5383). They pass in UTC, where CI and cloud sessions run, and fail on a machine far enough east. CI's vitest and nextest steps now run in Chatham time, where noon UTC is the next day and the clock is 45 minutes off. The first run there found two more: a day filter's test, and the noon moments in `query_random_filters.json`, whose writer now puts them at 10:00 UTC.
- **A race is found by making the answers late, and every session built that by hand** (5260, 5290, 5313, 5315, 5351, 5353). `E2E_LATE_ANSWERS` and `E2E_LATE_FRAMES` do it for a Playwright run, on the mock and on the bridge. A spec that defines `__TAURI_INTERNALS__` itself gets no late answers.
- **The weekly mutation lane went red each time the code grew** (5253, 5356, 5361, 5363). Its shards were cut to just fit their time. Each now has twice the time it needs. More shards would have run into the same wall a few weeks later.
- **A test that was red by itself was counted as a caught mutation** (5291, 5382). `just falsify` now says to check that the command passes without the mutation.

**Ran.** Vitest and nextest whole in Chatham time. The two finds above were the only failures, and the fixture failed its nextest test there as well as its vitest one; all pass now.

**Shown red.** `background-tabs` without its wait after the picker's Enter: 8 of 8 passed as usual, 4 of 8 failed with answers up to 300 ms late, and with the wait all 8 passed late too. `embed-and-link-pickers` without the focus wait of `saveBlock`: 1 of 8 failed as usual and 8 of 8 with frames 80 ms late; with the wait none did. Both on the mock; on the bridge, `outgoing-links` without its wait passed as usual and failed with late answers.
