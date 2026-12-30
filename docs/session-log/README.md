# Session log

Per-session entries. **One file per session.**

## Layout

- `session-N-<slug>.md` — one file per session; the slug comes from the session title.
- `session-NNNa-<slug>.md` — a merged duplicate number, split. When two merged logs share a number, every log holding it gets a, b and so on in merge order, retroactively, and its `# Session NNN` heading gains the same letter; that rename is the one change to a merged log the guards accept. New logs never take a suffix.
- `sessions-NNNN-NNNN.md` — frozen archives of 100 sessions each (`sessions-0001-0100.md` … `sessions-5201-5300.md`), newest first, one `## Session N` section per session.

`just session-archive` folds every closed hundred (every hundred below the one holding the highest number) into its archive: headings down one level, newest first, links pointed at the archive. It prints the commit command, which skips `session-log-immutable`. The newest hundred stays as individual files, even once it is complete; the numbering guard reads its max from them. The [reflect](../../.claude/skills/reflect/SKILL.md) skill runs it first.

## Discovery

```sh
ls docs/session-log/session-*.md | sort -V        # the recent, unarchived sessions
grep -n '^## Session 846 ' docs/session-log/sessions-*.md   # an archived one
```

## Adding a new session

`node scripts/next-session-log.mjs` prints the next free number (one past the max over `origin/main`, your branch and the open PRs' session logs); `--rename <file>` moves an unmerged log onto it and fixes its heading. The `session-log-numbering` guard accepts any unused number in a window above the max, so parallel PRs need not renumber when a sibling merges; its errors name the fix. Two PRs that took the same number at the same time both merge as they are, and the duplicate is split as under Layout: a renumbering push costs a whole CI run.

Never rename, edit or delete a merged log: it records what was believed at the time. A correction goes in the new session's log as a back-reference ("session-1430 said X; it was wrong because Y"), not as an edit or a PR comment. The `session-log-immutable` guard enforces this for `session-*.md`; the archives follow it by convention. Archiving is the one sanctioned deletion, and `just session-archive` prints the commit that skips the guard. Entry shape: `.claude/skills/agaric-pr/references/session-log.md`.
