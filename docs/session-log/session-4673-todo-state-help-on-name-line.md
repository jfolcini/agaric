# Session 4673 — Settings › Properties: todo_state's cycle help stays on the name's line on a phone

On a phone the Todo State row in Settings › Properties put its cycle-help info button alone on a second line, under the name (the grid cell #5925 gave it). The button now sits in the name's flex group, right after the name, at every width, so the row is one line like every other. That also drops the row's todo_state-only placement: Built-in and a user property's chevron take `sm:ml-auto` alike, and the phone grid's explicit cell placement and `gap-y-0` went with the second line. On desktop the button moved from beside Built-in to beside the name.

`mobile-overflow.spec.ts`'s Properties test now asks every row, the Todo State row included, to keep to one line, and the cycle help to sit on the name's line.

Checks: that test red on the old component (the help off the name's line, the row on two lines) and green with the fix; `mobile-overflow`, `phone-touch-targets`, `info-cues` and `settings-phone` pass (96); the `PropertyDefinitionsList` vitest file passes; `npm run typecheck`, oxlint and oxfmt pass.
