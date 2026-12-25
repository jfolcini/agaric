# Session 5332 — The mutants in what merged on the day before 1.1.0

Tests only, for the code merged after 8da454e40, so that the whole mutation run on the release commit finds nothing new.

- Stryker had no module for the changed frontend files. It ran over their changed lines alone, in three groups, with the tests of each group.
- The Rust ones were compiled into one build, each behind an environment variable, so a mutant cost a test run and no build. A mutant only runs its own package's tests, so what `agaric-engine` owns has to be tested there: a good part of `unseen.rs` was only reached from `agaric-sync`.
- The kernel's restore with its `!replay` inverted passed the tests of every package: none restored, through the kernel, a block with writes on record for a deferred purge. A delete that marked its descendants in the wrong doc passed them too.
- Changed SQL and match arms were broken by hand, as cargo-mutants leaves both alone.
- Kept from the `claude/query-mutants` branch: its tests of dates and names of properties in a filter.
- The page mode picker test failed once in CI. It pressed Enter while the rows of an earlier key were still listed, then typed on. Enter waits for the answer to what is typed, and more typing drops it, so `[[Name` stays in the text. The test now waits for the pick. Whether the app should keep that Enter is open.

What no test can show stays as it is. `replaceAll: true` handed to `editBlock`, which only asks for `base`. A dependency list that never changes. A state set to what it is.
