# Session 4885 — Keep the side-pane splitter focusable under oxlint 1.98

oxlint 1.98 (commit aebc5ea, the lint-and-build bump) reports `jsx-a11y/no-noninteractive-tabindex` on the side pane's resize handle. The handle is a `role="separator"` with `aria-valuenow`, which ARIA defines as a focusable widget (the window splitter), so the tab stop is right and the rule is wrong about it. A disable comment with that reason, on the one line, keeps the handle reachable by keyboard.

Red: `npx oxlint@1.98.0 -c .oxlintrc.json src` on `origin/main` prints the error at `SidePane.tsx:113`; with the comment it prints nothing. Seen first as the `lint` failure on Dependabot PR #7552, which merged nothing of its own into the error.
