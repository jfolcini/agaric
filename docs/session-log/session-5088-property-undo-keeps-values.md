# Session 5088 — undo after two merges into one key keeps each value

The random test `renames_and_merges_interleaved_with_writes_undo_cleanly_5841` went red on PR #7709, which changes no property code: a new draw. On page 2, which held `k0 = s2` and `k1 = s3`: set `k2`, delete `k1`, merge `k0` into `k1`, delete the moved value, rename `k1` to `n0`, merge `k2` into `n0`, then undo all six, newest first. The page ended with `k0 = s3` alone: `s2` was gone and `s3` sat under the wrong key.

The product was wrong, not the test's model. An undo of a set or delete is written under the key its value lives under now (`forward_in_space`, `reverse/property_ops.rs`). The walk remembered "another key's value moved in here" as a yes or no. A moved value deleted there lets a second one move in, so the first move out (the undo of the second merge) cleared the flag, and the second (the undo of the first merge) took the first delete's key along to the merged key. Its undo then wrote `s3` over `s2` there. The flag is now a count, in the walk and in the mock's copy (`forwardPropertyKey`). SQL and the space's doc agreed throughout: both were written under the wrong key. Since 0.22.0, the first release with key merges (#6196).

Every other reverse of a property or a definition op is a swap of what the op recorded, and the definition walk follows renames only, so nothing else keeps such a flag.

Tests, each red on `main`'s code and with the count turned back into the flag (`moved_in -= 1` to `moved_in = 0`, and `movedIn -= 1` to `movedIn = 0` in the mock):

- `a_delete_under_a_key_two_merges_moved_values_into_undoes_under_it_5841`, CI's draws as a fixed case: `(2, "k0"): "s3"` against `(2, "k0"): "s2", (2, "k1"): "s3"`.
- `a_key_stays_through_as_many_moves_out_as_moves_in_5841`, the walk alone: `("phase", "a")` against `("area", "a")`.
- `conformance/fixtures/property_key_merge_twice_undo.json`, the smallest script a person could run, on one block, through the commands and through the mock: `old` under `project` and `mine` gone.

The undo-all half of the random test now redoes every undo and expects the script's end state, in SQL and in the doc. Seen red with redo's commit turned into `drop(tx)` in `redo_page_op_inner`: "after redoing everything", the seed against the script's end. Seven more mutants of the three changed lines (`==` to `!=`, the guard to `true` and to `false`, `-=` to `+=` and `/=`, `+=` to `-=` and `*=`) die in the engine crate's own tests, five of them only in the new one; cargo-mutants is not installed here, so they went through `just falsify` by hand.

Ran: the random test at 5000 cases five times (25000 cases, none red), `just check-fe`, `just check-be`, the conformance fixtures on the backend and on the mock. `PROPTEST_CASES` does nothing here, since the test's config sets `cases: CASES`: the runs were of a test binary built with `const CASES: u32 = 5000`, the constant put back to 64 before anything else was built. Each took about 690 s alone, against 8 s for 64 cases.

The independent review found no defect in the code and one in this log: it did not say how the 25000 cases were run, which the paragraph above now does. The reviewer ran 3000 more cases the same way, none red.
