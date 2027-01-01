# Session 5668 — A tap during a swipe's fling in the tag table spec

`e2e/tag-page-table.spec.ts`, "a hold and a drag move a column, a swipe scrolls the table, and a tap opens the sheet", failed once in the bridge lane of #8280, which touches neither tables nor touch. The heading was tapped and its sheet never opened.

A swipe flings: the table scrolled on for 110 to 145 ms after the finger lifted. Chromium takes a tap in that time as "stop scrolling" and sends no click. The spec polled `scrollLeft`, which passes at once, and the trace has the tap about 70 ms after the lift. It now waits for the fling's `scrollend`, as the board's spec does (`advanced-query-board.spec.ts`).

Load does not bring it out: 16 runs beside three busy loops passed, because Playwright's scroll to the heading mostly ends the fling first. Sending the second touch over CDP does: of eight, the six 0 to 60 ms after the lift opened nothing, and the two at 300 ms opened the sheet.

Ran: the "with a finger" tests four times each on the bridge (16 passed), typecheck and lint.
