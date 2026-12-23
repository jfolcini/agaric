# Session 5131 — The mutants of a week's changes in the Tauri commands

The maintainer asked whether the PRs merged since the last full mutation run (`0d3fd157`, 2026-12-21) left mutants nobody killed or justified. This is part A of five: the Rust files under `src-tauri/src/commands/`.

cargo-mutants 27.1.0 finds 354 mutants on the changed lines. 78 do not build, most of them a `Default::default()` for a type that has none. The tests of `agaric` and `agaric-tests` killed 270 of the other 276. The six left:

- **The op count of a copy** (`copy_page_blocks_in_tx`, `+` to `*`), which led to a bug, below.
- **`hand_over_reminders`** answering nothing. An Android phone would set no alarm. No test called the command; one does now.
- **`get_keep_running`** answering always on or always off. The conformance queries read `tray::keep_running` under it, so only the weekly real-app spec called the command. One test for both.
- **`set_icon`** for phones, accepted: no test runs in a phone build.
- **`find_undo_group_inner`** refusing a window of 0. It is the sizing oracle of the undo tests and no command, so its guard is gone, and its test now holds the same guard of `undo_page_group_inner`, which no test gave a negative window.

## The bug: a write that cannot be undone

A paste, a page save or a template's copy is checked against the most ops one undo reverts. A new page or tag is two ops, its create and its space, and the count saw one: `pending_len` left out the ops queued without a dispatch, and `create_tag_in_space_in_tx` queued its second op nowhere. A paste that made 2420 pages and 100 tags was accepted, and its undo answered `cannot undo 5042 ops in a single batch (maximum is 5000)`. Both ops count now, so that paste is refused before it writes. The code is older than the week. Two paths still write a few ops after their last check, and only content within a few ops of the cap could tell: `add_meeting` after its template's copy, and a page save that ends a repeating task's series.

That paste takes 40 seconds in a test, so it is not committed. `a_new_page_and_a_new_tag_each_count_as_the_two_ops_they_write` holds the count, and `a_template_over_the_op_cap_creates_an_empty_day` now sits on the exact cap: a day of 5000 ops is copied and one of 5001 is not. That also kills the `*`.

## How it ran

One build per mutant would have been hours. A throwaway program rewrote the listed lines so that one build holds every mutant behind an environment variable, a first run of all 4253 tests noted which mutants each test reaches, and each mutant then met only those tests. Sixteen went through the real `cargo mutants` as well, each against the tests expected to kill it: the four killed here, four of `pending_len`, four the program had first rewritten differently from the tool, and four others killed before. It caught all sixteen.

## Seen red

- `just falsify` on `create_tag_in_space_in_tx` (its space op dropped again): `a tag after it`, 3 for 4.
- On `main`'s code, the two op-count tests: `a page`, 1 for 2, and a day filled with the template that should have been refused.
- `just falsify` on `undo_page_group_inner` (`window_ms < 0` to `< -1`): `undo_page_group_rejects_negative_window_ms` got `Ok([])`.
- `just falsify` on `hand_over_reminders` (its answer emptied): `[]` for `["Pay rent"]`.
- The tray test against both its mutants, in the switched build and in the real tool.

`cargo nextest run -p agaric -p agaric-tests`: 4261 passed. `just clippy` clean. `just e2e-related` picks the whole bridge and WebdriverIO lanes, which are left to CI.
