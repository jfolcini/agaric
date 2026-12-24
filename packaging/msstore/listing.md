# The Microsoft Store listing

The text of [Agaric's page](https://apps.microsoft.com/detail/9PNX580F5GPB), which Partner Center keeps and no workflow uploads. Change it here first, then paste it there ([docs/BUILD.md § Microsoft Store](../../docs/BUILD.md#microsoft-store) says when). The Snap Store's (`packaging/snap/snapcraft.yaml`) and AppImageHub's (`packaging/appimagehub/`) tell the same story.

The fields are plain text: no Markdown, and no web addresses in the description.

## Short description

At most 270 characters show without a click.

```text
Notes, a daily journal and tasks in one place, kept on your own devices. Pair your PC with your phone and they sync directly, with no account and no cloud.
```

## Description

```text
Agaric is a note-taking app for one person and their own devices. Write in today's page, turn a line into a task, link it to another page, and find it again later. Everything is kept in a database on your PC. There is no account, no server and no cloud copy.

It is for someone who thinks in outlines, keeps a daily journal, tracks tasks beside their notes, and wants a phone and a computer to hold the same notes without a subscription.

WHAT YOU CAN DO

Journal: a page for each day, shown as a day, a week, a month or one continuous stream.

Outline: every paragraph, heading or task is a block that nests, folds and drags. Edit one block at a time, or the whole page as one document.

Tasks: give any block a state, a priority, a due date and a repeat rule. The Agenda gathers the tasks of every page.

Links and tags: link pages with [[page]] and tag with #tag. Renaming breaks nothing, every page lists what links to it, and a graph shows how your pages connect.

Search: find words in every note, and narrow the results by tag, task state or date.

Capture: press Ctrl+Alt+N in any app to write a note without leaving it.

Files: attach files, see images in place, record voice notes, and highlight PDFs. Windows' own voice can read a page aloud.

Make it yours: light and dark, a choice of looks and themes, or your own stylesheet.

SYNC WITHOUT A SERVER

Pair your devices once, by QR code or a four-word passphrase, and they sync directly over your own network while Agaric is open on both. For devices on different networks there is an optional relay, run by a third party, which cannot read your notes. It is off until you turn it on.

YOUR NOTES STAY YOURS

Import Markdown, Org, and exports from other note apps. Export everything as Markdown files at any time, or keep a folder of Markdown files in step with your notes. Agaric has no telemetry and no ads, and it is free software (GPL-3.0-or-later).

WHAT IT DOES NOT DO

No cloud copy, so keep a second paired device or an export as your backup. No iPhone or iPad app. No shared notes: it is made for one person.

Agaric also runs on Android, Linux and macOS.
```

## Product features

One field each.

```text
A daily journal: day, week, month or one continuous stream
An outline of blocks that nest, fold and drag
Tasks with priorities, due dates and repeats, gathered in an Agenda
Page links and tags that survive a rename
Search in every note, with filters
Quick Capture from any app with Ctrl+Alt+N
Direct sync between your own devices, with no server
Markdown import and export
No account, no ads, no telemetry
```

## Screenshots

`just pictures stores` takes them, into `ui-review-out/stores/`. In this order, each with its caption:

| File | Caption |
| --- | --- |
| `day.png` | Today's page, with the tasks of every other page beside it |
| `page.png` | A page: headings, nested blocks, tasks with dates, a tip and a table |
| `week.png` | The week in seven columns, each day with its first words and its tasks |
| `agenda.png` | The Agenda gathers the open tasks of every page, day by day |
| `month.png` | The month, with the first words of each day |
| `search.png` | Search finds a word in every note, grouped by page |
| `graph.png` | The graph shows how pages link to each other |
| `looks.png` | Two of the looks in one picture: Fly agaric in light, Foxfire in dark |
