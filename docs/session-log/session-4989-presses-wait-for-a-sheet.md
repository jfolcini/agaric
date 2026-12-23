# Session 4989 — Playwright presses wait for an opening sheet

#7271: a spec clicked *Add property* in the block drawer, nothing opened, and the PR's CI run went red.

**Cause.** The drawer slides in. The press went down on the button mid-slide and the release came up beside it, so the browser made no click. In the trace the button was at x = 869 when pressed and rests at 793–907. Playwright waits for a stable box, which on a loaded runner is two equal reads between two late frames. The app is not changed: a person's press does not land on a button that is still flying in.

**Why a fixture.** 44 mock-lane specs make their first press in a sheet within 600 ms of its opening (132 presses, counted with throwaway instrumentation on the whole lane), so a helper each spec has to remember would miss most of them. `arrivedSheets` in `e2e/helpers.ts` marks a sheet once its own animations end, and a locator handler holds every Playwright action while an open sheet lacks the mark. The three waits written by hand for the same race (`openPageMobile`, `control-heights`, `phone-touch-targets`) are gone. The ones that remain come before a measurement, which `evaluate` makes without the handler.

**Traps**, both found by running the whole mock lane.
- A sheet that closes while another opens (a menu row that opens a dialog, on a phone) must not count: the handler's locator matched two and threw. Only `data-state="open"` does.
- Marking the slide at `animationstart` leaves a frame in which the sheet is on screen and unmarked, and a press got through it. The sheet now counts as sliding from its insertion.

**Red first.** `npx playwright test e2e/sliding-sheet-press.spec.ts --repeat-each=12 --workers=6` with `e2e/helpers.ts` as on `main`: 12 of 12 red, the picker never opens. With the fixture, 20 of 20.

**Suites.** Both Playwright lanes whole on this diff: 1,702 passed on the mock, 1,520 on the bridge, none failed. With #7633 merged in, the 17 changed specs of both sides: 114 passed on the mock.
