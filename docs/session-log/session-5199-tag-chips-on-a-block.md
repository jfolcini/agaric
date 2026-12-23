# Session 5199 — a tag attached to a block shows on its row

The maintainer asked for it after PR 7 of the lists plan (#7603): the bar's *Tag* attaches a tag without touching the text, and nothing on the page showed it.

- A chip per attached tag sits with the row's dates and properties, in block and page mode. It is the page header's tag chip: a click opens the tag, the × or `Delete` on it takes the tag off, with *Undo*.
- `list_block_tags_in_page` reads the tags of all the page's blocks at once, a new read command and no new table or column. Its key holds the page store's count of finished loads and the graph's structure key, so a tag added, removed or deleted here, by an undo, over MCP or by a sync is read again. Names and colours come from the caches every chip reads.
- A tag the text already holds is left out, and so are inherited tags.
- Where a block is read-only (an embed, the side reader, under a tag's page) the chip has no control. A canvas card draws no metadata row, so it shows none; the docs say so.

Mutants left alive on the new lines change nothing one can see: the name in the query key, a log text, the shared empty list that only saves a render, and two guards in the mock that a later filter repeats.
