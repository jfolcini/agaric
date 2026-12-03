# Session 4644 — MCP cursor arguments say they are opaque

The user's desktop log had four `invalid cursor: Invalid last symbol 0x30 ('0')` errors from `search_blocks_inner`, each with `cursor: "20"`. The app's own search panel passes back the `next_cursor` it was given; the caller was an MCP agent that guessed the cursor was a row offset, because the `search` tool's `cursor` argument had no description.

**Fix.** The `cursor` argument of `search`, `list_backlinks` and the two history tools now says it is an opaque cursor from a prior response. The backend rejection was correct and is unchanged.

**Ran:** the `tool_descriptions` snapshot test, updated and then re-run with `INSTA_UPDATE=no`.
