# Session 5573 — an agent says what it read

`update_block_content` over MCP wrote the agent's text over whatever the block held: what the user typed, or a sync brought, after the agent read it was gone, with page history the only way back. Session 5326 did this for the app's own saves.

## What changed

The tool takes an optional `base`, the content the agent read. `edit_block_resolving_names_in_tx`, which the tool and its `batch` op share, compares it with the block's text inside the edit's transaction and refuses a block that holds another text (`refuse_a_block_changed_since`): `ValidationCode::RequiresRefresh`, nothing written, and the text the block holds now at the end of the message, to make the edit again on. Without `base` the tool writes as before. The tool's description and the read-write primer tell the agent to pass it.

A read tool gives a content block's links by name, so the block's text is named the same way before it is compared (`name_refs_on`, `name_refs` on the transaction's connection), and the refusal gives it that way. The stored text passes too: a write tool's result gives that, so an agent that edits a block twice depends on it, and so does `search` with offsets.

## Choices

- **Refuse, not merge.** The app's save replays the user's keystrokes on the newer text (`rebase_edit`). An agent's text is a new whole made from the old one, and a merge of a rewrite with the user's edit is a sentence neither wrote. `edit_page_markdown` already refuses a page changed since its `base`, with the same code.
- **Optional.** Required would break every client that writes today, for a block the agent may never have read (it made it a moment ago). The description asks for it instead.
- **The text in the error, not a second read.** The agent needs the present text to redo the edit, and a `get_block` after the refusal can be stale again. The activity feed's entry keeps the first 200 characters of an error, as of any error; nothing in the app shows that text (`ActivityFeed.tsx` reads the entry's summary and whether it failed).
- **The refusal says the block does not hold `base`**, not that it changed: a `search` row is cut at 512 characters, `get_page_markdown` writes some links differently, and a linked page renamed since the read changes the named text, so an agent can be refused on a block nobody touched. It retries with the text given.
- **The row's text is compared**, the one the read tools gave.
- **No spec on the real binary.** The tests drive the registry and `dispatch_tool_call`, which is everything between the socket and the commands.

## Reds

No red on main: `base` is an unknown argument there. Each part was broken once with `just falsify`, over `cargo nextest run --workspace --lib` on the new tests:

- never refusing, and the tool not passing `base` on: `update_block_content_made_from_a_text_the_block_no_longer_holds_is_refused` and `update_block_content_refusal_gives_a_page_title_as_stored` at their `expect_err`;
- `batch` not passing it on: `batch_refuses_an_update_made_from_a_text_the_block_no_longer_holds` at its `expect_err`;
- the block's text not named: `left: "[[01MB…]] called twice"`, `right: "[[Marta]] called twice"`;
- the stored text refused: `made from the stored text: Validation { code: Some(RequiresRefresh) … }`;
- the named text refused: `made from the text the refusal gave: Validation …`;
- a page's title named like a content block: `left: "About [[Marta]]"`, `right: "About [[01MB…]]"`.

## What ran

`just check-be`: format, clippy, and the 4,622 tests the change can break, green but for `conformance_fuzz::mock_matches_backend_on_fixed_seed_op_chains_6567`, which wants `node_modules` and ran in a worktree without one. With it, and on `main` as of #8126: the MCP, Markdown and fuzz tests, 675, green.
