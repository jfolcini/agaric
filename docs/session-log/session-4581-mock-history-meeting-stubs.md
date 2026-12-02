# Session 4581 — the mock leaves the meeting and the History view's writes and diffs to the real backend

The maintainer approved a cleanup of #6529 on 2026-11-19, and this PR does it. The tauri-mock's `add_meeting`, `revert_ops`, `restore_page_to_op`, `compute_edit_diff`, `compute_block_vs_current_diff` and `compact_op_log_cmd` now refuse with a validation error (`needsRealBackend` in `handlers/shared.ts`) that tells an `npm run dev` user the action needs the real backend. Page-level undo and redo stay, so Ctrl+Z still works in `npm run dev`. So do their reversal core (`revert.ts`, `reversePayloadFor`) and the three history reads. `revert_ops` was never on the Ctrl+Z path: the frontend undoes with `undo_ops` / `undo_page_op` and redoes with `redo_page_op`.

**Mock-lane reach was measured, not inferred.** One run of the mock lane on main logged every dispatch of the six commands: 1391 tests across both mock projects, each with a trace. Two tests reached them:
- `font-size-scaling`'s 'block history and the trash' opens a block's diff. The whole spec joined `REAL_BACKEND_SPECS`.
- `history-advanced`'s compaction test was `@mock-only` because only the mock's seed held backdated ops. It now runs on the bridge, where every op is fresh, and asserts that Compact now removes 0 operations and keeps the total.

**Conformance.** The stubbed commands still have fixtures, authored by the backend.
- `COMMANDS_BACKEND_ONLY` (`conformance-command.ts`) lists them with their reason. The replay skips their ops, and the command leg drops their records.
- `BACKEND_ONLY_WRITE` (`conformance.test.ts`) lists the fixtures whose end state a skipped op writes, and their snapshot and query legs skip.
- `conformance-coverage.test.ts`'s stale-skip check reads the new set too.
- Emptying either list reddens the fixtures it covers, so neither list is longer than it needs to be.
- **Trap:** `tag_page` and `undo_ops_by_ref` each ended with one `revert_ops` op. Listing them in `BACKEND_ONLY_WRITE` would have skipped their whole snapshot leg, so `create_tag_page` would have had no mock end-state check left. The review caught this with a mutation, and each revert moved into a fixture of its own, `tag_page_revert` and `revert_ops_by_ref`, authored with `CONFORMANCE_UPDATE=1`. The update rewrites every fixture's formatting, so restore the untouched ones after checking that their JSON is unchanged.

**Tests.**
- Mock cases that covered only the deleted code are gone.
- Cases that used `revert_ops` as a vehicle now use `undo_ops` or `redo_page_op`. `reverse-payload.test.ts` pins the reverse payload through redo, which reverses the undo row.
- `MeetingDialog.test.tsx` asserts what the dialog sends to a test-local fake, because the mock can no longer make a meeting. `meeting_add.json` and the bridge's `meeting-attachments.spec.ts` pin the durable effect.
- `real-backend-stubs.test.ts` pins every stub's refusal, keyed on `COMMANDS_BACKEND_ONLY`, so a waiver cannot outlive its stub.

Stage 3 of #6529 stays paused, and its parked branches were not touched.

Ran:
- `npm run typecheck`
- vitest over `src/lib/tauri-mock`, `src/lib/__tests__/tauri-mock.test.ts` and `MeetingDialog.test.tsx`
- `prek run --files` and `prek run --hook-stage manual --files` over the touched files (gitleaks skipped: its Go download is blocked in the cloud box)
- `npx knip`
- the instrumented mock-lane run
- `font-size-scaling` and `history-advanced` on the bridge: 30/30 pass. Breaking `compute_edit_diff_inner` and `compact_op_log_cmd_inner`, then rebuilding, reddened the history test at each font size on its diff and the compaction test on its toast.
- falsifications of the stub test, both conformance lists and MeetingDialog's Cancel check
