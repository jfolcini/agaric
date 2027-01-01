# History

Global operation log — every edit Agaric has applied, in reverse chronological order.
Opened from the Trash's *Edit history* button.

- **Page history**: the page menu's *Page history* opens the view scoped to that page.
  It names the page, lists and restores that page's operations only, and *Show all pages* goes back to the whole log.
- **Block history**: *History* in a block's menu (right-click, or long-press on touch) opens a sheet with only that block's edits.
  Every version of its text can be restored there, the first one too.
- **Rows** name the operation in words (*Edit*, *Add tag*, …) with an icon per kind, and link the page it was made on, but for a change of that page's own title.
  A change synced from a paired device names it (by its truncated id until it has a name).
  An op an MCP agent wrote carries a badge with the agent's name.
  A property op shows the key and the value set (*Space → Work*), a page or space named by its title; a list marker reads *Bullet list*, *Ordered list* or *No list*.
  *Add tag* and *Remove tag* show the tag.
  A deletion names the page or shows the text it deleted, or says *(deleted for good)* once that is gone from the Trash too.
- **Edits in a row**: edits of one block within five minutes, with no other change between them, are one row that says how many; its button lists them.
  While such a row is ticked or its diff is open, the next edit gets a row of its own.
  Ticked while closed, the row stands for all of them.
- **Filter bar**: filter by kind of change. A kind with no changes says so and offers *Clear filter*.
  There is no user-vs-agent or date-range filter.
- **Diff toggle**: word-level diff for edits.
- **Multi-select** + **batch revert** — selecting a set of ops and pressing Enter reverts them all, newest first. The message afterwards offers *Undo*, and the list stays where it was.
  `Ctrl+A` selects the changes that are loaded; the bar says so while older ones are not.
- **Go back to here**: an entry's button (*Go back* on touch) undoes every operation after it, after a confirmation that says where: on the one page whose history is shown, or on every page of all your spaces.
  To undo a single change, revert that entry instead. The message afterwards offers *Undo*.
- **Blocks deleted for good** keep their history: *Deleted for good* is listed in the space its block was in, and in the history of the page it was deleted from, with the earlier operations of that block and of the blocks deleted with it.
  Those operations cannot be reverted: reverting one is refused, and *Go back to here* skips them.
  It also skips, and counts, an edit or move of a block another device has deleted, and a tag or link whose target was deleted for good.
- **Keys**: `j` / `k` for next / previous; `Home` / `End` for first / last; `PageDown` / `PageUp` to page.
- **Remove old history**: operations older than 90 days are removed in a daily pass while the app is idle.
  The collapsed card at the top of the whole log shows how many are old enough, and *Remove…* removes them after a confirmation.
