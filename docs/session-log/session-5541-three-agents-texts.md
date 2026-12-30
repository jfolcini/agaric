# Session 5541 — Three out-of-date sentences in the nested AGENTS.md files

The maintainer approved the exact words of all three.

- `src-tauri/src/mcp/AGENTS.md`: a broken Windows arm surfaces in the weekly `desktop-boot` lane too, which builds Windows since #7646, not only at tag time.
- `e2e/AGENTS.md`: `activeRoleDialog` finds any `[role="dialog"]`. `TemplatePicker`, its example of a dialog without a `data-slot`, has one since #8079.
- `src/components/__tests__/AGENTS.md`: dialogs and sheets give the focus back by themselves since #8088 (`useReturnFocus`), so a caller no longer has to.
