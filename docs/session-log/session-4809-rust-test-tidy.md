# Session 4809 — Rust test sleeps, the main.rs test binary, exact counts

Items 2, 3 and 6 of plan #7458.

- **`shutdown_aborts_in_flight_tasks`.** A oneshot handshake replaces the 50 ms sleep: the task builds its `DropFlag` guard, then signals, and the test calls `shutdown()` only after that. Before, an abort that landed before the task's first poll dropped the future without ever building the guard, and the test failed at its 1 s poll; the old comment called that a pass. Red: removing `abort_all()` in the coordinator fails the test with "shutdown() must abort in-flight tasks within 1s".
- **Dead sleeps deleted.** After `shutdown()` in three `enqueue_shutdown` tests (`shutdown()` stores the flag with Release before returning and every enqueue path loads it with Acquire first), and between deletes in `reverse_tests`, `session_save_tests` and `soft_delete::tests` (`next_delete_ms()` hands out strictly increasing values per process). Each touched test ran 5 times green.
- **main.rs.** `[[bin]] agaric` has `test = false`; nextest lists 15 binaries, was 16, same 8695 tests. `agaric-mcp` is still discovered.
- **Exact counts.** `page_integration` drops a `>` that followed the exact count; `init_pool_recover_blocks_from_op_log_73` asserts 2 (PAGE1 and RECOV1; CHILD1 was never in the op log).

Ran `just check-be` (8676 related tests passed) and the touched tests by name.
