# Session 5074 — unused parts are gone

The half of PR 9 of the design-system sweep (#7602) that does not touch `src/index.css`.

- No screen used these, only their own tests: six sidebar parts, `CardAction`, `CardFooter`, `DialogClose`, `AlertDialogTrigger`, `SheetClose`, Badge's `status` and `link` tones and its `xs` and `lg` sizes, and three images left from the project template. `docs/UX.md` no longer sends anyone to the `status` tone.
- The command `list_unfinished_tasks` had no caller in the app. It goes with its query, its mock and its fixture steps; the agenda reads tasks by property.
- `PopoverContent` is never wider than the window by itself, so its callers no longer say so. `GraphFilterBar` and `BlockListItem` still do: other work has those files. The check of that width moved from the link popover's test to the popover's own.
- The headings on a tag's page (*Pages*, *Blocks*, *Also tagged*) are the shared `SectionHeading`, the last of the fourth part.

Nothing on a screen changes. The colour tokens wait for `src/index.css`.
