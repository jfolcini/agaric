# Session 5609 — pending review notes: import, mirror and backend

The lines of #7338 on import, the mirror, agent access and the backend, in one pull request.

Faults a user could see, each with a test shown red first:

- **Importing twice.** Notes of one title that made `Title` and `Title (2)` update both the next time, where the second became `Title (3)`. A Logseq graph imported again keeps its `((references))` across notes, where each became its raw code.
- **A refused value on a new block** no longer costs the block its `^name` or its fold.
- **The mirror.** Why a file could not be written or read is said in the app's language: the backend sends a kind, `FailureReason`, in place of an English sentence. An adopted file with a front matter line kept as text (`created_at`) is read in when it is edited elsewhere, and keeps that line. The notice that nothing is read back goes when reading back is turned off while a tick runs.
- **Letters beyond a to z.** `path:` filters, the start of a tag's name and page aliases find a letter in either case (`été` finds *Été*). `LIKE` and `LOWER()` fold ASCII only, so these patterns are a `GLOB` that spells out each case, as text filters have been since #8155. An alias spelled as asked still comes first.
- **A bold Logseq video** keeps its bold: no space goes before the closing `**`.
- **Import buttons on a tablet** wrap inside their card. Every language had one that ran out at 768 px, not only German.

Clean-ups, and two scripts:

- `watch-prs.sh` holds back *can merge* while `main` is red and names a red check before it looks at whether the pull request can merge. It says there is room in CI on every pass that has some.
- `nextest-no-midnight.sh` also moves a run that starts after 22:00.
- That script's time zone also showed a test that failed in any run started after 23:00 UTC: `created_and_last_edited_use_ulid_creation_time_5286` stored midnight UTC on 1 April, which is March in St. John's. It stores noon now.
- `mdFilesToUnits` takes its options by name, `BatchOp::UpdateBlockContent` calls its text `content` again, and code that did nothing is gone from the draft, the queue warning, the vault boot, the activity feed and the import runner.

Reds: each new test was run against the code it covers, broken in one place: the two import tests, the refused value, the edited adopted file, the hold, the tag, alias and `path:` answers (Rust, and the two fixtures the mock shares), the fold of the import's details, the bold video, the buttons at 780 px and the German reasons. Then all 9,656 Rust tests, 12,306 frontend tests under `src/lib` and those of the settings and hooks.

The review found two edits the first version lost, now fixed with a test each. An adopted file that keeps `created_at` was spliced against the page as it is now, not as the file was last written, so an outside edit took back one made in the app. *Edit as Markdown* read the blocks between two typed `---` lines as one block; only the mirror's own save may do that now (`SourceSaveFlags::front_block`). A repeated title that updates `Title (2)` also says so, as the page may be the user's own.

Left as they are, each with its reason on #7338: `move_blocks` names one page in the activity feed, a Notion page whose first column is empty, the two helpers of the import runner, and the second sentence about a reserved name in front matter.
