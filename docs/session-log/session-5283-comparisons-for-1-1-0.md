# Session 5283 — The comparisons, up to what 1.1.0 ships

Brings the four comparison pages up to the changes merged since session 5222, each line checked against the code or its feature page on `main`.

**Changed**

- Agents: access per space, and names instead of ids in what the tools return (#7821).
- Search ignores case and the accents of A to Z (#7823). *Engine* against Obsidian goes from Partial to Done, the one status that moved: accents were what it was marked down for. The cell says what still tells them apart.
- `tag:` also finds a tag typed in the text (#7825), and the one date editor is in filters, *New meeting* and *Set property* too (#7817).
- The heading list after `#` (#7861) was in both matrices; the Obsidian summary now has it.

**Left as it was**

- `/template` (#7824) and sync with the window hidden (#7819) came with #7861.
- Waiting for the last saves on every way of quitting (#7820): no row speaks of quitting, and nothing there contradicts it.

**Ran:** the pre-commit hooks, which check paths and the scorecard. Only Markdown changed, so no test suite.
