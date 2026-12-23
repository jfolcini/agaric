# Session 5035 — the agent-token spec no longer clicks through a toast

`e2e-tauri/mcp-agent-token.e2e.ts` failed once on #7668: "create-agent-dialog still not displayed". The screenshot showed the "Agent access enabled" toast over the *Add agent* button. Run here with the binaries of that CI run and a trace of the pointer events, it failed the same way: the press landed on the button at 140 ms, the rising toast covered it at 147 ms, and the click at 154 ms went to the page behind both, so no dialog opened.

The spec now scrolls the button to the middle first, as it already does for *Revoke* and *Disconnect all*. With the same trace, the press and the click both land on the button. No app code changes: the gap is a few milliseconds of a test that clicks as soon as it can.
