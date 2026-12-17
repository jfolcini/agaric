# Session 4812 — Search cancellation tests that can fail

Item 1 of plan #7458. The in-flight search-cancel tests raced a 5 ms sleep and accepted `Ok`, so deleting either `token.cancelled()` arm left them green.

- The tests now hold the only connection of a one-connection pool (`single_slot_pool()`, shared with `slow_acquire_logs_warning`), poll the search once to show it is parked past its up-front `is_cancelled()` check, then cancel and release, so only the `select!` arm can produce `Cancelled`. `current_thread` runtime, `tokio::join!` on the two searches; no sleeps.
- `cancellation_drops_in_flight_query` leg 2 requires `Err(Cancelled)` for the cancelled search and exactly 10 rows for its un-cancelled sibling; it supersedes `cancellation_does_not_lose_in_flight_results` (which accepted `Ok | Cancelled`), deleted. New `partitioned_regex_in_flight_cancel_returns_cancelled` covers the arm in `regex_partitioned_scan`.
- Red: `just falsify` adding `if false` to the arm in `fts/search/fetch.rs` turns exactly the first test red ("must yield AppError::Cancelled, got Ok"); the same on `fts/toggle_filter.rs` turns exactly the regex test red. Each touched test ran 5 times green; `just check-be` passed.
- Left alone: `rapid_fire_burst_pattern_does_not_starve_pool` still accepts `Ok | Cancelled` for intermediate keystrokes; it pins pool starvation, not the cancel outcome.
