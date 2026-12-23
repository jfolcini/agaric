# A second brain with an agent

At the end, the AI assistant you already use can read your notes: ask what you decided, what your week was about or what belongs together, and it answers from what you wrote.
When you are ready, it can also tidy and draft, with every change under its name and yours to undo.

**What leaves your computer.**
Agaric itself sends nothing.
The assistant does: whatever it reads goes to the service behind it, unless it runs on your own computer.
Decide first which notes it may see.

## Set it up

You need Agaric on a computer and an assistant that can use MCP servers, such as Claude Desktop, Claude Code, Cursor or Continue.

1. Open *Settings › Agent access* and turn on *Let agents connect*.
2. Press *Add agent* and give it a name.
3. Leave *Access* on *Read only*.
4. Untick *All spaces, including new ones* and tick the spaces it may read.
   Keep private notes in a space of their own and leave that one out: the agent cannot list it, search it or open it.
5. Press *Add*, then copy the setup from the agent's row.
   *Copy Claude Code command* is a line to paste into a terminal.
   *Copy Claude Desktop config* goes into the assistant's MCP settings; Cursor and Continue take the same command and arguments.
   If those settings already have an `mcpServers` part, add only the agent's entry inside it.
   Both hold the agent's token, so treat them like a password.
6. Restart the assistant while Agaric is open, and ask: “Which Agaric spaces can you see?”

## Five things to ask

The first three work with a read-only agent; the other two need one that may write (see *Let it write* below).
The answers come from the notes of someone with a garden and a trip to plan.

**“What did I decide about watering the garden? Link the notes.”**
Drip irrigation for the south bed, fed from a tank, on 24 November.
With it comes an `agaric://` link that opens that note in Agaric.

**“Look back over last week in my journal: what happened, and what is still open?”**
The landscaper's visit, the price of the tanks, the flights Marta found.
Then the tasks not done yet, such as the call to the dentist.

**“Which of my pages have no links, and which of them belong together?”**
*Rainwater tank* and *Drip irrigation*, because one feeds the other, and the journal days that mention a tank.

**“Turn the notes of the meeting with the landscaper into tasks with dates.”**
A short list under the notes: measure the south wall by the 24th, ask the neighbours, answer her by the end of January.
They are real tasks, so your Agenda shows them too.

**“Draft a page about Lisbon from what is scattered in my journal, and refer to the block behind each line.”**
What is settled, what is open and what to see, with the note it came from beside each line.

## Write so that it finds things

What helps you find a note helps an agent too:

- **One thing per block.** A block is what it finds, quotes and links.
- **Say the name.** “Flights for Lisbon found” turns up under Lisbon; “found flights” does not.
- **Link people, places and projects** with `[[…]]`.
- **Tag what you will ask for.** With `#decision` on every decision, “list my decisions” misses none.
- **Give lists properties.** With an `author` on every book, it can list and count by author; a read-and-write agent fills in the missing ones.

## Let it write

An agent's access cannot be changed later, so add a second one with *Read and write* and set it up the same way.
Two careful ways to begin:

- **A page of its own.** Revoke the first agent (the bin in its row), remove it from the assistant's settings, and tell the new one: “Write only on the page *From my assistant*.” From there it can link to all your notes. This is a request; Agaric does not enforce it.
- **A space of its own.** Give the new agent only a space called *Drafts*, and keep the read-only one for your notes. It cannot change anything else, but its drafts cannot link to your notes: a link there makes an empty page in *Drafts*. For the Lisbon page above, choose the first way.

*Recent activity*, further down the same settings page, lists each call with the agent's name.
*Undo* (the arrow beside a call) takes that change back; a new page can be two calls, one for the page and one for its text.
*Revert session* takes back every change still listed since the assistant connected, so look at what else it did first.
The list keeps only the latest calls and is empty after a restart.
For older ones open *Trash › Edit history*, or *Page history* in a page's menu: an agent's changes carry its name there. Select them and choose *Revert selected*.

## A week with it

- **Monday:** you ask what is due this week.
- **Thursday:** you type notes while the landscaper talks, then ask for tasks with dates. You correct one date.
- **Friday:** you ask for the Lisbon page. It is too long, so you undo its calls and ask for a shorter one.
- **Sunday:** you ask for a look back, and write the two lines that matter into your journal yourself.

## Go further

- [Agent access](../features/agent-access.md) has the details, and shows how to run one tool from a script.

## What it does not do

- **Only on a computer.** What an agent writes there reaches your phone by sync.
- **Only while Agaric runs.** Closing the window quits it, unless *Keep running when I close the window* is on in *Settings › General*. If the assistant started first, restart it.
- **It does not speak up.** Agaric does not tell an agent that a note changed ([#6552](https://github.com/jfolcini/agaric/issues/6552)).
- **It finds words, not meanings.** A note about “watering” turns up for “irrigation” only if the agent tries both.
- **A space left out is not a vault.** If a note the agent may read refers to one you later moved to that space, the agent can still see its title or first line.
- **Read only has one exception.** Asking for a journal day that does not exist yet can create that empty day.
