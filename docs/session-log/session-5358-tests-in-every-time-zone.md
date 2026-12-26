# Session 5358 — tests in every time zone

Before 1.1.0 the whole vitest and nextest suites ran under UTC+14, UTC-11, India and New York time. All but one of the tests that failed named a day and gave a fixed UTC instant for it, and noon UTC is the next day from UTC+12 on, New Zealand's time in part. No failure was the app's.

- Each now takes its instant from a local time: seven vitest files, five tests in `property_datetime_cmd_tests.rs` and the backlink battery's `starts` rows.
- A type change from datetime to date keeps its fixed instant and expects that instant's local day.
- The Markdown datetime test took any offset to end in `:00`; India's is `+05:30`. It now checks only that there is one.
- The conformance fixture `property_datetime` is JSON, so it writes the instants a day filter matches as `$LOCAL 2026-11-14T12:00`. Both runners expand that to the stored instant when they read the file, and `CONFORMANCE_UPDATE=1` writes it back.

Vitest's `--sequence.shuffle` also shuffles the tests inside a file. About twenty files fail that way because one test leaves state for the next; nothing runs them so, and they stay as they are.
