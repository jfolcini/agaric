# Hand-over for #7901: one document for the whole vault

Not to be merged. Material for the builders, taken out of the sync review of 25 December 2026.

- `report.md`: the parts of the review about the documents, moves, deletes, the experiments and the plan. Paths `notes/…` and `exp/…` in it are not here.
- `prototype.diff`: the prototype against the branch that became #7884, about 190 lines in the app's code, switched by `ONE_DOC`. It shows which places matter; it is not the code to ship.
- `one_doc.rs`: its new module, the conversion (`join`) included. Statics stand in for what the document itself would keep.
- `probe.rs`: the random test with moves between spaces and with the conversion half way. `src-tauri/src/spaces/everyday_history_tests.rs` on main is its cleaned-up form without the conversion.
- `model/`: Loro alone, without the app: `src/bin/purge.rs` for "delete for good" as a mark, `src/bin/cost.rs` for size and speed.
- `cases-cutoff.txt`, `cases-drags.txt`, `cases-back.txt`: which named cases on the branches `claude/moved-pages-cutoff`, `-drags` and `-back` hold in any design, and which only describe the old repairs.
