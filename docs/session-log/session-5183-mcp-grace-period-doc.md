# Session 5183 — what the MCP disconnect wait is for

`src-tauri/src/mcp/AGENTS.md` said that the wait at a disconnect lets "the reply and activity entry" land. Only the reply needs it: rmcp runs each handler in a task of its own, so a call outlives its connection and reaches the activity feed either way. #7766 has the test for that and corrected the same claim in `server.rs`; this file was left because it needs the maintainer's approval, which they gave.

No code changed, so no suite ran.
