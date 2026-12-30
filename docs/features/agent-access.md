<!-- markdownlint-disable MD060 -->
# Agent Access

Agaric exposes itself to AI agents (Claude Desktop, Cursor, Continue, and any other MCP-capable client) via the **Model Context Protocol (MCP)** over a local socket / named pipe.
Agents can read and write to your vault using the same primitives the UI uses.
There's an in-app activity feed so you can watch (and revert) what an agent does.

## What you can do

- **Let agents connect** (Settings → Agent access): one switch turns the MCP server on or off for every agent.
  Phones and tablets have no Agent access tab for now: no other app there can reach the socket, so agents are set up on a computer and what they write arrives by sync.
- **Give each client its own agent** (Settings → Agent access → Agents): a name, read-only or read-write (for all its spaces or space by space), the spaces it may use, and a token.
  Copy its Claude Desktop config or Claude Code command from its row; revoke it there too.
- **Watch agent activity and undo it** in *Recent activity* (Settings → Agent access): undo one call, or revert a whole session.
- **Run one tool from a script** with `agaric-mcp call` (see [From a script](#from-a-script)).
- **Open Agaric from another app** via the `agaric://` deep-link scheme.
- **Capture from another app** into [Quick Capture](journal-and-agenda.md#quick-capture) with an `agaric://capture?text=…` link from a bookmarklet, a launcher or a script (see [deep links](#agaric-deep-links)).
  On Android, Agaric is in the share sheet for text: sharing a link or a paragraph from another app opens Quick Capture holding it, and nothing is saved until you press *Capture* (images and files are not accepted).
  Selecting text in another app offers *Agaric* in the menu beside *Copy*, which does the same.
- **Hold Agaric's icon on Android** for *New note* (Quick Capture), *Today* (the journal's Day view) and *Search* (the search sheet on *All pages*); drag one out to keep it on the home screen.
  They are there once Agaric has been opened, named in its language, and open over the page you left.
- **Add the *Quick capture* tile on Android**: pull down the quick settings, press the pencil, and drag *Quick capture* in from the tiles below.
  It opens Quick Capture, after the phone is unlocked if it was locked, and is named in the phone's language.

## How agents connect

Agaric runs a local MCP server when MCP is enabled: a Unix domain socket (Linux / macOS) or a Windows named pipe — never an open TCP port, so two computers cannot share one Agaric's MCP (pair them via [sync.md](sync.md) instead).
Agents connect through the stdio bridge (`agaric-mcp`) bundled with the app, which presents an agent's token before anything else:

```json
{
  "mcpServers": {
    "agaric-planner-3kq9vz": {
      "command": "/Applications/Agaric.app/Contents/MacOS/agaric-mcp",
      "args": ["--socket", "/path/to/mcp.sock", "--token", "agt_…"]
    }
  }
}
```

Settings → Agent access makes that entry for you: add an agent, then use its row's *Copy Claude Desktop config* or *Copy Claude Code command* (`claude mcp add -s user <name> -- "<bridge>" --socket "<path>" --token <token>`).
`<bridge>` is the `agaric-mcp` bridge that ships with the app.
On Linux, an AppImage keeps a copy of the bridge in the app's data folder, so the config survives moving or updating the AppImage, and links `~/.local/bin/agaric-mcp` to it when that name is free.
Cursor and Continue use the same command and arguments under their own MCP config keys.
While the switch is on, the tab shows the socket's path and its connection count, with *Disconnect all* while any agent is connected; if Agaric could not open the socket, a line there says that agents can't connect.
*Disconnect all* closes the connections at once, without asking: an agent can connect again right away.
To shut one out, revoke it.

Each agent has:

- **A name**, unique among your agents, which its edits carry as their origin (`agent:<name>`): the activity feed, the History view and the `page_history` / `block_history` tools show it.
  What the client calls itself is not used.
- **Read-only or read-write.**
  A read-only agent gets only the read tools; a write tool is an unknown tool to it.
  With *Read and write* and a list of spaces, each ticked space has its own choice, so an agent can write in one and only read another.
- **Spaces**: every space, including ones created later, or a list.
  The agent sees and uses only those (see [Space scoping](#space-scoping)).
- **A token** (`agt_` and 32 hex digits) that works only against this device's socket.
  Agents are not synced.

An agent's row shows its access, its spaces (*No spaces left* once they were all deleted; a space a read-write agent only reads is marked *Read only*) and when it was last used.

A connection without a token, or with one no agent holds, is refused with an error naming Settings → Agent access, and closed.
Revoking an agent refuses its next call, even on a connection that is still open.
To change an agent's access, revoke it and add a new one.

## From a script

`agaric-mcp call <tool> <json>` runs one tool and exits, for a cron job, a git hook, a launcher or a shell alias.
It connects as the bridge does, with the same `--token`, `--socket` and `$AGARIC_MCP_SOCKET`, so the agent's mode and spaces apply.
`<json>` is the tool's arguments as one JSON object; `list_spaces` with `'{}'` gives the space ids.

```sh
# Append to today's journal (a read-write agent's token)
agaric-mcp --token agt_… call capture '{"space_id":"01HZ…","content":"Call the plumber"}'

# Search, and read the hits with jq
agaric-mcp --token agt_… call search '{"space_id":"01HZ…","query":"plumber"}' | jq -r '.items[].content'
```

The tool's result is printed on stdout as one line of JSON, and the exit status is 0.
A call the app refuses (an unknown tool, a write tool on a read-only agent's token, a bad argument, a revoked token) prints the app's message on stderr and exits 1, as does an app that is not running.
Arguments that are not a JSON object, or a missing `--token`, exit 2 before connecting.

## What agents can do

A read-only agent gets the read tools; a read-write agent gets the write tools as well.
Agents can:

- read pages, blocks, backlinks, tags, property definitions, the agenda, attachments, the trash and history (`page_history`, `block_history`), search a space (`search`) and run the query builder's queries (`query`);
- read and edit a whole page as Markdown (`get_page_markdown`, `edit_page_markdown`), as *Edit as Markdown* does: a page changed since the agent read it is refused, so the agent reads it again;
- write blocks (`append_block`, `append_markdown`, `update_block_content`, `move_blocks`, `delete_block`, `restore_block`), set and delete properties, add and remove tags, set page aliases, create pages and tags, and move a page to another space (`move_page_to_space`);
- say what an edit of a block was made from (`update_block_content` with `base`, the text the agent read): if you typed in the block, or a sync changed it, after the agent read it, the edit is refused and the agent is given the text the block holds now. An edit without `base` replaces whatever the block holds;
- apply several writes as one undo (`batch`): if any of them is refused, nothing is written;
- add to and read the journal (`capture`, `get_journal`, `list_journal`, `journal_for_date`), with dates like `today` read on this device's clock;
- attach a file from this device (`attach_file`, with the same types and 50 MB cap as the app) and add a meeting page with its recording, transcript and summary (`add_meeting`, as `/meeting` does; see [editor.md](editor.md#file-attachments));
- name pages and tags instead of ids (`resolve`, or a name wherever a page or tag id is taken).

Each tool's arguments are described to the agent by the server.
Block text comes back with the names of the pages and tags it links (`[[Marta]]`, `#travel`, and `[[Journal#^ULID]]` for a block), in every tool that returns it, and the agent can write that text back in the same space as it is.
Where a name would not read back as the same page, tag or block, that block's text keeps the ids (`[[ULID]]`, `#[ULID]`, `((ULID))`), as it does in a `search` that asks for match offsets.
Large reads come back in parts: the agent passes `next_cursor` back to continue, and no block is skipped.

Behaviours worth knowing:

- `append_markdown` and `capture` read Markdown exactly as a paste in the app reads it ([import-export.md](import-export.md)), so a page read with `get_page_markdown` appends back as the same blocks.
  A `[[Name]]` or `#name` that matches nothing in the space creates that page or tag, as a paste does.
- One exception to read-only: `journal_for_date` creates a missing journal day within a year of today, even for a read-only agent, with the space's journal template.
- Moving a page to a space that defines some of its properties differently removes those values; the agent must acknowledge the loss first, and one undo of the move brings them back.
  A page whose title or alias the target space already uses does not move.
- `undo` reverts the agent's own writes, as the feed's Undo does, and refuses ones written by you or another agent.
- A `batch` or page move that would write more operations than one undo can revert is refused.

Every tool call:

- Is **logged to the activity feed** (see [Activity feed](#activity-feed)).
- Is **revertable**: agent writes go through the same op log as yours, so the History view lists them (badged with the agent's name) and can revert them, as the feed's Undo does.
  Page-level `Ctrl+Z` undoes what an agent wrote while the page was open as it undoes your changes.

## Space scoping

Every tool except `list_spaces` takes a required `space_id` and works inside that space: listings and searches return only its rows, a block or page in another space is refused, and new pages, tags and captures are created there.
A call without it is refused with an error naming the field.
`list_spaces` lists the spaces the agent may use, each with its `access`: `read_only` or `read_write`.

An agent limited to some spaces is refused, before the tool runs, any call that names another space; the refusal reaches the activity feed.
So is a write tool called with a space the agent may only read.
Moving a page to another space needs write access to both, and so does undoing that move (`undo` with the space the page goes back to as `target_space_id`).
The `journal_for_date` exception [above](#what-agents-can-do) holds in a space it only reads too.

### What a limited agent can still see

The limit guards against an agent's mistakes; it is not isolation.
Through a link or a move you made, an agent can still see a title, a block's first line or an id from a space it may not use (in rendered Markdown, history, backlinks, or an error message).
A linked page of another space is shown by its id, not its title, and so is everything else that block links.
A link it writes to another space's block is written as plain text instead.
If a space's contents must not reach an agent, don't give it the space, and don't link or move pages between that space and the agent's.

## Activity feed

*Recent activity* in Settings → Agent access lists recent tool calls, newest first.
It stays visible with the switch off, so past agent writes can still be undone.
Each entry shows the tool, a short summary, the agent's name and how long ago it ran; a failed call's summary is red.
A call that read a page or wrote to one page alone names it; click the name to open the page, in its own space. A page in the trash is named without a link.
A successful write has an **Undo** button that reverts that call.

Summaries show counts, dates, property keys and short id prefixes (for example `search — 4 matches`), never your text: no block content, titles, tag names, search queries or text property values.
The page's name is looked up when the feed is shown and is not kept with the entry.

The feed is local to each device and kept in memory: agent activity isn't synced and doesn't survive a restart.
For a lasting record, use the History view.

## Session revert

A connection that made two or more writes gets a header, *N agent actions*, with **Revert session**, which undoes all of them after a confirmation.
It reverts the session's writes that are still in the feed, newest first, so it reverts exactly what you can see.
The revert is itself recorded in the op log, so you can undo it if you change your mind: select its entries in the History view and choose **Revert selected**.
For a subset, or for writes that have scrolled out of the feed, use the History view.

## `agaric://` deep links

External tools (and you, from anywhere on the OS) can open Agaric to a specific target with a URL:

| URL | What it does |
| --- | --- |
| `agaric://block/<id>` | Open the page containing the block; scroll the block into view; focus it. |
| `agaric://page/<id>` | Open the page in the active tab. |
| `agaric://settings/<tab>` | Open Settings to a specific tab (e.g. `agent`, `keyboard`, `data`). |
| `agaric://settings/safe-mode` | Turn custom CSS off and open Settings › Appearance ([appearance.md](appearance.md#custom-css)). |
| `agaric://capture?text=<text>` | Open Quick Capture holding the text. Nothing is saved until you press *Capture*. |

Agents are told of the block and page links, so an agent can cite the notes behind an answer.
A block or page link switches to its space first; a link to a block or page that no longer exists shows *Link target not found*.

The OS handler is registered when the app is installed; an AppImage registers it on its first start.
From a terminal: `open agaric://...` (macOS), `xdg-open` (Linux), `start` (Windows).

A page's kebab → *Export* → *Copy app link* copies its `agaric://page/<id>` link, to paste into a calendar entry or a task manager.

The capture link takes one parameter, `text`, URL-encoded (`encodeURIComponent`).
A bookmarklet that captures the page you are reading: `javascript:location.href='agaric://capture?text='+encodeURIComponent(document.title+' '+location.href)`.
Without `text` Quick Capture opens as you left it.
Newlines, `[[links]]` and `#tags` arrive as plain text, as if typed.
If Quick Capture already holds text, the link's goes below it.
A malformed link opens nothing; a text too long for one block opens nothing and says so.

On **Android** no link opens the app yet: the scheme is not registered there.

## Pitfalls to know

- **A very large session cannot be reverted in one go.**
  Revert session is refused when the session wrote too many operations; undo its entries one by one or use the History view.
