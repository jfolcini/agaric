# Session 5210 — Agents read a page by its title and cite notes by link

The walk for the agent guide (#7792) ran the debug build of the app, with agents made in Settings, and carried out each request through the real `agaric-mcp` over the socket, picking calls from the tool descriptions alone. The faults it showed are fixed here.

- **`get_page`, `get_page_markdown` and `list_backlinks` refused a page's title** (`Invalid ULID 'Reading list'`), while the primer, `resolve` and `docs/features/agent-access.md` say a name works wherever a page id does. They resolve it now, as `page_history` and the write tools do. An unknown name is refused as such, so `list_backlinks` still never answers a mangled id with an empty list; the error is `Validation` where it was `Ulid`, the same JSON-RPC code.
- **Nothing told an agent that `agaric://block/<ULID>` opens a block**, so "link the notes" could not be answered with links. The primer both modes serve says so.
- **`get_agenda` rows did not say which page a task is on**, where `search` and `query` do. They carry `page_title`.
- **An undone agent action offered *Undo* again** once Settings had been left and opened, and *Revert session* counted it again: the feed kept what was undone in component state, and the backend keeps the entries. A second Undo of an edit puts the old text over whatever was typed since. The set lives beside the hook now, for as long as the app runs, as the entries do.

The empty Agents list told a new user to replace `agaric-ro` and `agaric-rw` entries they never had. It says to copy the agent's config into the client, and what to do with those entries if they are there, in the five languages.

Red first: `page_reads_take_the_page_by_name` (`by title: Ulid("Invalid ULID 'garden'…`), `get_agenda_rows_carry_their_page_title` (`Null` for `"Garden"`), `instructions_name_the_links_that_open_a_note`, `keeps an undone action undone after the tab is left and opened again` (the button was still there), and the empty state's text.

Edited assertions: `list_backlinks_malformed_block_id_errors_rather_than_empty` expects `Validation`; the empty-state test in `AgentList.test.tsx` expects the new sentence; the snapshot of the read tools' descriptions.

Left for the maintainer, in the issue: `search` and `query` print links as ids, a read-and-write agent cannot be read-only in some of its spaces, and search does not ignore accents.
