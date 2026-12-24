# Session 5212 — The guide to a second brain with an agent

`docs/guides/second-brain-with-an-agent.md`, one of the guides of #7792. The index and the other guides are another session's.

Every line about the app was done in it: a debug build under Xvfb, driven by WebDriver, on a vault of one person's notes brought in by the Markdown import (a garden, a trip to Lisbon, a reading list, five weeks of journal) and a second space left out. The agents were made in *Settings › Agent access*, and their tools were called through the real `agaric-mcp` over the socket. Which tool to call was chosen from the descriptions alone, by a small client; no assistant service was used, so the wording of an answer is ours and only the notes behind it are shown.

- **Reading.** Decisions by words and by `#decision`, a week from `list_journal` and `get_journal`, open tasks by `query`, pages without links by the `Orphan` filter and a search for what they share.
- **Writing.** Tasks from meeting notes by `append_markdown`, authors on a reading list by one `batch`, a page draft whose lines end in `((block))` references, which the app shows as chips.
- **The limits.** A read-only agent's `capture` is an unknown tool; a space left out is refused by id, missing from `list_spaces`, and a search does not find its words.
- **Taking it back.** *Undo* on one call, *Revert session* on three, the agent's own `undo`, its refusal to undo the user's edit, and the agent's name on its rows in History.

The guide rests on the faults fixed beside it (session 5210): before them no agent was told of the `agaric://` link it promises.

Not walked: pasting the config into a named assistant, and what each one does with an `agaric://` link. The link itself was opened by a second start of the app.

Why the guide sends the Lisbon page to an agent that shares your notes' space: an agent that writes in one space cannot link to notes in another. The link becomes plain text, and a `[[Name]]` makes an empty page of that name in the agent's space.

A second session then followed the guide literally in the app with a vault of its own. Every step worked; it found six places where the wording fell short: what a left-out space can still show, how much *Revert session* takes back, what becomes of links in a *Drafts* space, the old entry left in the assistant, a config that already has `mcpServers`, and the arrow that is *Undo*.
