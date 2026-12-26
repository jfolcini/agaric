# Session 5383 — pending review notes

Eight lines of #7338, each checked against the code before anything was changed. Three were done, one had been done already, four stay as they are.

**Done**

- #7917: `DraftWrite::Written` holds only the record. Its test helper `written_text` reads the text from the record's payload, so five assertions gained `.as_deref()` or a closure and check the same values.
- #7925, the duplicate-title test: both times are local now. With the cue cut to its date, the test passed in India and at UTC+14 before, and fails in both now.
- #7925, `property_datetime.json`: the fixed instant is `08:31Z`. Re-authored under `TZ=Asia/Tehran`, the old one came back as `$LOCAL` in two places; the new one stays.

**Done before this session**

- #7935: `HeadingDrag` has had its `index`, and no second cast, since #7939.

**Stays**

- #7931: `useTableSort` is gone. #7939 made it `useTableView`, which also reads the filters and drops both when the engine cannot run the query. Inlined, `QueryResult` goes from 24 to 25, the most oxlint allows.
- #7934: with one `case` per kind, `astToFilterProjection` has a complexity of 26, over the limit of 25. `TREE_ONLY` is what keeps it under.
- #7936: the popup does follow its content's size, but its side is chosen once, so that typing does not move the field. Without `refClasses` that happens while the list is still a spinner: with 110 px below the chip and the classes 1.5 s late, the list ran 80 px past the bottom of the window (56 px at a width of 500), where today it opens above the chip.
- #7946: `Intl.DisplayNames.of` is typed `string | undefined`, so without `?? code` the typecheck fails.

**A trap:** `scripts/lib/away-from-midnight.ts` moves a vitest run to `Etc/GMT+2` from 22:30 local time, so `TZ=Asia/Kolkata npx vitest` in the evening there does not run in India. The India runs above used a copy of the config without that import.
