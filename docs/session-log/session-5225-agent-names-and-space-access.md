# Session 5225 — Agents see names, and access per space

Refs #7792: "Agents: page names, access" from its last comment.

- **Names in every read tool.** `search`, `query`, `get_block`, `get_page`, `list_backlinks`, `get_agenda`, `list_trash` and both histories write `[[Marta]]`, `#travel` and `[[Journal#^ULID]]` where the stored text holds ids. `name_refs` reuses the naming of the agent's page read, so a name is written only when the importer reads it back as the same id, and what an agent read can go back through `update_block_content` unchanged. A block that links a page of another space keeps all its ids, as in `get_page_markdown`.
- `search` with `include_match_offsets` keeps the stored text, because the offsets point into it. Histories are named before the 80-character clip, which would cut a token in two.
- **Access per space.** A read-write agent can have spaces it only reads (`read_only_space_ids`). `ConnectedAgent::authorize` refuses a write tool that names one, so the refusal reaches the activity feed as the other refusals do; a page move names two spaces and needs write in both. `list_spaces` gives each space's `access`.
- No migration: `mcp_agents.space_ids` is a JSON list, and a space that is only read is stored in it as `{"read_only": id}`. A plain id still means the agent's own mode, so rows from before load with the access they had.
- The form shows a choice per ticked space only once the agent is *Read and write* and has a list of spaces. An agent that would write nowhere is created read-only, so it gets only the read tools.
- Undoing a page move writes in the space the page goes back to, which the gate did not see: an agent re-added under its old name with less access could move the page back. `undo` now refuses such a revert unless the call names that space as `target_space_id`, which the gate checks. It closes the same hole for a space the agent may not use at all. Found by the independent review.
- `journal_for_date` stays a read tool with its one bounded create, in a space the agent only reads as for a read-only agent.
- Left out: changing the access of an existing agent. It needs its own command, form and mock handler, and a connection fixes its tool set when it opens.

**Reds**

- Before the change (`cargo nextest run -p agaric --lib -E 'test(7792)'`): `search` answered `[[<ULID>|She]] called, see ((<ULID>))…` for the wanted `[[Marta|She]] called, see [[Journal#^<ULID>]]…`; the cross-space test failed on the block that links its own space.
- `just falsify`, then `test(mcp::agents)`: with the read-only check out of `check_spaces`, the refusal test and the property test over modes, spaces and calls fail. With names written in a `search` that asks for offsets, the read-tools test fails.
- `just falsify`, vitest `src/components/agent-access`: the read-only ids not sent, the downgrade to read-only gone, and the row's *(Read only)* gone each fail one test.
- `undoing_a_move_into_a_space_the_agent_only_reads_is_refused_7792`, before its fix: the undo returned `Ok` and moved the page.
- The first CI run was red in the real-binary lane: `e2e-tauri/` creates its agents through a raw `invoke`, which typecheck does not cover, without the new `readOnlySpaceIds`.
- Bridge: `mcp-agents.spec.ts` fails when the dialog does not send the read-only ids.

Edited assertions: `space_args_cover_every_tool_schema_5667` lets `undo`'s `target_space_id` be optional, since `undo` refuses when it is needed and missing; the tool-description snapshot (`list_spaces`, `include_match_offsets`), and `mcp_agents_lifecycle.json`, which gained a space, an agent that only reads one of its spaces and a refusal. `insert_agent` and `create_mcp_agent` calls take one more argument. The conformance replay resolves labels in `readOnlySpaceIds` on both sides.

Not run here: the whole mock, bridge and WebdriverIO lanes, which `bindings.ts` selects; they are CI's.
