# Session 5036 — the welcome says what the app is for, and offers one example page

Part of #7605. The welcome was a card of three tips about gestures and keys, with a button that made two pages of more tips. It now says what Agaric is, and *Start writing* closes it with the cursor in today's page. Below it are three rows: an example page, bringing notes in, and connecting the other device.

The example page, *Start here*, is ten lines, each the thing it talks about: a task to tick, one due today, a link to the page *Ideas*, a tag. On a touch screen its words are for a finger. Asked for twice it opens the page that is there, as its owner left it. An attempt that failed is carried on from its last line, so nothing is made double. A failed attempt and an owner who deleted the last lines look the same, so those lines are added back; a state or date the owner gave a line stays.

*Start writing* chosen from Settings › About went to today's page without a cursor when that page already had lines: the journal places one only on an empty day. The welcome now places it in the last line.

The spec `e2e/example-page.spec.ts` runs on the real commands. Its first form passed with the due date taken out, because the Agenda lists undated tasks too; it now reads the date on the row.

Reds, each with the code broken on purpose: the link written as `Ideas` instead of its id, and the due date left out, both with `just e2e-bridge e2e/example-page.spec.ts`; `focusToday()` left out, with `npx playwright test e2e/onboarding-first-run.spec.ts`. Run: the related vitest suites, that spec on the bridge, the touched specs on the mock. The whole Playwright, bridge and WebdriverIO lanes were left to CI.
