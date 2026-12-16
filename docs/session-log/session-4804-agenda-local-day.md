# Session 4804 — the projected-agenda midnight job rolls on the local day

Issue #7457 item BE-APP-1. `projected_agenda_midnight_tick` and its boot seed in `lib.rs::projected_agenda_midnight_job` compared a UTC day number, but `rebuild_projected_agenda_cache` anchors `.+` / `++` projections on the local date, and `list_projected_agenda_inner` reads by the local date. A non-empty agenda window is served from the cache whatever `rebuild_today` says (`cache_is_fresh` only gates the empty-window fallback). So at UTC-8 a `.+1d` task showed yesterday's projection for the 16 hours between local midnight and UTC midnight; at UTC+X, for X hours after local midnight.

The tick and the seed now take `maintenance::local_day_number()` (renamed from `utc_day_number`), which is `day_number(&Local::now())`. `day_number` is generic over the time zone, so a test pins it with fixed offsets on both sides of UTC without depending on the machine's zone. The four tick tests that computed `Utc::now()` themselves now compute `Local::now()`. The comment in `commands/agenda.rs::read_projected_agenda_horizon` that called the mismatch "latency, not correctness" and "tracked separately" is gone: both claims were false.

Not changed: `lib.rs::log_build_each_day` stays on the UTC day, since it follows the log appender, which rolls in UTC.

**Reds.** `cargo test -p agaric --lib` (no `just` or `nextest` on this box) with `node scripts/falsify.mjs`:
- `day_number` body to `now.naive_utc().date()` (the old UTC semantics): `the_midnight_day_is_the_local_date_on_either_side_of_utc` fails "03:00 UTC on the 16th is still the 15th at UTC-8" (left 739966, right 739965).
- `day_number` body to `min(date_naive, naive_utc().date())` (breaks only the east arm): the same test fails "20:00 UTC on the 15th is already the 16th at UTC+9".
- `local_day_number` back to `Utc::now()`, run at 23:26 UTC with `TZ=Etc/GMT-14`: four tick tests fail (`fires_on_first_call`, `skips_same_day`, `fires_on_day_rollover`, `cas_prevents_double_enqueue`), each with left 739966, right 739967. In a UTC zone, which is what CI runs, they cannot redden; the fixed-offset test is the one that holds the fix there.

**Ran.** The seven midnight tests pass under the machine zone, `TZ=Etc/GMT-14` and `TZ=Etc/GMT+12`. `cargo fmt --check` and `cargo clippy --workspace --all-targets -- -D warnings` are clean. A first `cargo test` run failed `cas_prevents_double_enqueue` with a SQLite disk I/O error in `agaric-store::test_support`, where threads in one process race to build the migrated template; the rerun passed. Under nextest, which runs one process per test, that race does not arise.

**No e2e.** The mock has no maintenance daemon, and neither the bridge nor the e2e-tauri smoke lane can move the clock across local midnight with a zone offset, so no lane can show this failure.
