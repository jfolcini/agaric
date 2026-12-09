# Session 4736b — the MCP space guard fails closed, and stale proptest seeds fail a test

Two Tier 2 items of #7341, each replacing a prose rule with a check.

**Space guard.** `with_space_guard` only checked when the write opened a `CommandTx` in the same task, so a write that skipped it passed silently, and `each_write_tool_opens_one_command_transaction_5402` covered a hand list of tools. Now `SpaceGuard` carries a `checked` flag that `check_space_guard` sets, and `with_space_guard` turns an `Ok` write whose guard never checked into `AppError::Internal`. A guard with no blocks has nothing to check and passes: `undo` with an empty `op_refs` returns before it opens a transaction. The test, renamed `each_write_tool_checks_its_space_inside_its_one_transaction_5402`, walks the read-write `list_tools()` minus the read tools. It fails a write tool it does not call. It records each call's steps (`WriteStep::OpenTx` from `begin_immediate`, `WriteStep::SpaceCheck` from `validate_block_in_space`, test-only task-local), and requires one transaction first, with a space check after it unless the tool is in `NO_TARGET` (`create_page`, `create_tag`, `capture`; verified: none of them checks a space). It went red on the one live miss, `set_page_aliases` with `[SpaceCheck, OpenTx]`, which now goes through the guard.

**Proptest seeds.** proptest 1.12's `FileFailurePersistence::SourceParallel` derives a seed path from the test's source, below its nearest `lib.rs`/`main.rs` ancestor. `app_tests/proptest_seeds.rs` maps every file under a `proptest-regressions/` directory of the workspace back to a source file that mentions `proptest`. It found three orphans. `loro/engine_proptest.txt` moved to `agaric-engine/proptest-regressions/loro/`, where its test lives now. `dag/proptest_b2.txt` was deleted: its `AdvGraph` test is gone from the tree. `mcp/tools_ro.txt` was a third orphan the issue did not list: `tools_ro.rs` holds no proptest. It was deleted, because its one seed shrinks to the same `query = "A"` case as a seed already in `mcp/tools_ro/tests.txt`.

**Prose deleted, per a maintainer ruling relayed mid-session.** Once code enforces a rule, its prose goes, and the check's failure message must name the fix. Three sections were deleted:
- the space-guard sentence in `src-tauri/src/mcp/AGENTS.md`;
- the seed-path sentence in `src-tauri/tests/AGENTS.md`;
- the JSON-RPC error-code section in `src-tauri/src/mcp/AGENTS.md`. `app_error_to_rmcp` now lists every `AppError` variant with no wildcard, so the compiler asks a new variant for its code.

The walk test's two assertion messages now say what to do.

Merging `main` conflicted with #7342, which had turned the error-code section into a pointer to its tests. The conflict was resolved by deleting the section, per the ruling. The log moved from 4709 to 4736 because main's max had passed 4709.

Trap: the pre-push verify's MCP smoke phase needs `cargo build --bin agaric-mcp` first. Otherwise every `stub_binary_*` test fails with that hint, and the push is refused.

Falsified: no `checked.set(true)` reds the walk (`append_block` fails internal); no empty-guard exemption reds the unit test; a dropped `create_tag` call reds the coverage assertion; `append_block` in `NO_TARGET` reds both it and `capture`. The seed test was red on the three orphans before the move.

Ran: `cargo nextest run --workspace` over `mcp::` and the moved seeds' proptests, `cargo clippy --workspace --all-targets -- -D warnings`.
