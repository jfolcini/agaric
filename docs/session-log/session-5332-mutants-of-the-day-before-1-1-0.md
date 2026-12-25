# Session 5332 — The mutants in what merged on the day before 1.1.0

Tests only, for the code merged after 8da454e40, so that the whole mutation run on the release commit finds nothing new.

- Stryker had no module for the changed frontend files. It ran over their changed lines alone, in three groups, with the tests of each group.
- The Rust mutants were compiled into one build, each behind an environment variable, so a mutant cost a test run and no build. A mutant only runs its own package's tests: the rows an op leaves for a deferred purge were tested in `agaric-sync` alone, so the kernel's half of it survived in `agaric-engine`.
- Changed SQL and match arms were broken by hand, as cargo-mutants leaves both alone.
- Kept from the `claude/query-mutants` branch: its tests of dates and names of properties in a filter.

What no test can show stays as it is. `replaceAll: true` handed to `editBlock`, which only asks for `base`. A dependency list that never changes. A state set to what it is.
