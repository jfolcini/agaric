# Session 5010 — commands and doors

Second of the five PRs of #7604. The palette finds commands by everyday words and lists up to three of them without `>`; a day in words offers that journal day; Templates and the edit history have a door each; three pickers take Enter.

- **Words begin, never contain.** `wordsBegin` (`src/lib/word-starts.ts`) is the matching rule of PR 1's settings search, now shared. `>` keeps its substring match on a command's name and adds the word rule for its other names. Rows for Settings sections carry no other names: `>work` found *Settings › Spaces* through "workspaces".
- **Commands wait for the first answer.** They could show at once, but then a fast Enter runs a command where a page of that very name is about to come.
- **cmdk keeps its choice when a row comes in above it.** Remounting the rows does not help: of several items unmounted in one commit, only the last one's cleanup runs, so the choice stays on a row by its value. The palette now holds the choice itself and gives it to the better match when one arrives.
- **The search finds no tags**, only a tag's `Tag/…` page. That page stands for the tag; a tag without one gets the row it has under `#`, from the space's tag list, read once when the palette opens.
- **A date format may hold slashes**, so a bookmark or a recent chip takes the last part of the stored title before it formats the day: `04/11/2026` had become `2026`.
- **#7628 had merged a narrower rule**: with no page found, the views named by the text. The rule of this PR replaces it and its tests, so "back" and "theme" now find their commands, which those tests refused.
- **`typedDay`** (`src/lib/typed-day.ts`) is the wrapper for typed dates that #7604 expected from #7603, which has not started. It adds weekdays to `parseDate`, whose own answers stay as they are because queries use it to tell a date from a word. The short forms #7603 lists ("3d", "eow", "15th") go into it.
- A day picked in `[[` that has no page is a create row holding its date as `title`; `[[tomorrow]]` typed whole still makes a page of that name, as any closed link does.
- The chip of a day linked in a note reads `2026-12-24`, as before; `claude/journal-day-dates` works on those.

Left for PR 5: the two rows in Settings that open Templates and the edit history.

Shown red with `just falsify <file> <old> <new> -- npx vitest run <test>`:

- `CommandPalette.tsx`: the choice handed to the better match, both halves of the wait for an answer, the page before the commands, the tag's page and the tag without one, the day dropped when its page is listed and that page put first, each thing that makes "No matches" untrue.
- `CommandsModeBody.tsx`: three letters, three commands, each command's other names, the Settings sections left out of the first open, *Sync now* offline and during a sync.
- `PageTagSection.tsx`: Enter while an input method composes. `BookmarksSection.tsx`, `QuickAccessBar.tsx`: a day in a format with slashes.
- `block-link-picker.ts`: the page a day has, its one listing, the page of the very name before it, and that page listed once.
- `source-buffer-pickers.ts`, `SuggestionList.tsx`, `typed-day.ts`: each condition that tells a day from a *Create* row, the three letters, the trim.

An order "named so before other names" survived its mutant: no word tells the two apart, so it went.

Ran: the vitest files of every folder touched, the whole mock e2e lane, and on the bridge the picker, template and Pages header specs. Not run locally: the full vitest and bridge suites, WebdriverIO.
