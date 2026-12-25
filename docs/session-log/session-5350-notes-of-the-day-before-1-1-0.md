# Session 5350 — The reviewers' notes on the last seventeen pull requests before 1.1.0

The non-blocking notes on what merged between #7862 and #7913, and the mutants that survived in it.

**What read wrong.**

- A query sorted by a page reference put a page with an empty title first; it now goes last, with the other blanks.
- A property sort with no property picked yet was sent as a sort by an empty key. It is left out until one is picked.
- Restoring a page to a step looks up the delete that each restore names by device and time. Two deletes in one millisecond, one on either side of the step, could be taken for each other; the block's own delete now comes first. The block's id alone is no key, because a restore can name a block below the one deleted.

**`space` is never deleted.** The undo of a page's first space logs `DeleteProperty(space)` and #7907 made the undo leave the row alone, but a boot that replayed the op still emptied `space_id`. `project_delete_property_to_sql` now writes nothing for `space`, so the undo and the replay agree and the undo's own check is gone. The `delete_property` command could log the same op, though nothing in the app calls it so and the agent tools already refused it. The command and the browser mock refuse it now, and two tests of clearing a space that way went with it.

**The merged tags in use** are found with one read of the vault's text, not one per merged tag, and `TagTie::stands` asks for its own tag only.

**A draft written back at boot** wrote its text twice. The first write only mattered to tests whose block ids were in lowercase, which no real id is. A test now fails without `pending.revert()`.

**Tests send ops with the origin they have.** Two helpers stored every op of another device as the user's; they go through `collect_ops_for_peer` and `insert_replicated_op` now.

**The random query test** found that its model still sorted an untitled page as empty text. The model takes it as no value now, as the query does.

**Mutants.** The search syntax and the query text of #7892 have tests for the mutants that survived in them. What is left there cannot fail a test: `filterToQueryText` keeps a text only when it reads back as the same filter, so a mutant that writes other words is dropped by that check, and the case labels of `searchTree` and `astToFilterProjection` that do nothing fall through to the same answer.
