# Session 5243 — Seven backend fixes for 1.1.0

Refs #7786, #7687, #7693, #7765, #7700: what those five pull requests left open, and two gaps found beside them.

- **Reminders leave out templates.** `due_tasks` and `hand_over` skip the tasks on a template page and on the journal template, as the agenda does.
- **A computer syncs while its window is hidden or minimised.** *Keep running* promised it, but the periodic round stopped with the window. The gate stays in the sync daemon, where many tests use it to silence the round; a computer hands the daemon hooks that never background (`LifecycleHooks::never_backgrounded`), a phone the app's own.
- **Only `template: true` makes a template.** The guards behind the agenda, the projection, the tag counts, the properties a tag offers and the queries tested that the property was there, so a note imported with Obsidian's `template: Daily` was hidden from all of them and listed in no Templates view. They test the value now. `Derivation::Agenda` and `Derivation::TagUsage` go up a version, so a vault with such notes rebuilds both caches once at boot; the projection is rebuilt at every boot.
- **The Agent access tab says when nothing listens.** `McpStatus.listening` is `McpLifecycle::is_running`. That flag is set before the bind, so `mcp_set_enabled` waits until the bind has succeeded or failed; without the wait the status read right after the switch called a failing bind a running server.
- **A press on *Sync now* asks again for a refused file.** It forgets `RefusedOffers` for that peer.
- `mdns_is_reaching_us` uses `<`, as the sweep that evicts the same entry does.
- `hand_over`'s comment said a passed reminder is announced at once. That is true of today's only: an alarm of an earlier day is taken back and not announced.

**Reds**

- Before the fixes: the new or extended tests in `foreground`, `cache::agenda`, `cache::tests`, `cache::tags`, `query::tests`, `agenda_cmd_tests`, `tag_properties_cmd_tests`, `reminders`, `sync_cmd_tests`, `session_supervisor` and `AgentAccessTab.test.tsx`, and the fixture `tag_count_excludes_templates`.
- With `just falsify`: `sync_daemon_goes_on_while_a_computers_window_is_hidden` with the app's own hooks handed over; `a_failed_bind_has_cleared_running_once_it_settles` without the wait.
- Bridge: `agenda-projected-repeat.spec.ts` with the value test taken out of `fetch_cached_projected_agenda` ("Sweep the path" not found). Its dated row stays green with either agenda guard broken, because the Due panel also merges the open tasks; the projected row is the one that proves it.

Edited fixtures: the oracle's and the materializer's template pages carried a date, a number or a boolean as the property's value, and carry the text `true` now, as the app writes it. The golden hashes of the two derivations moved.

Not seen on a device: sync from the tray. The steps are on #6514, #6515 and #7715.

Ran: clippy, typecheck, lint, the backend and frontend tests related to the change, the conformance fixtures on both sides, and the bridge spec above. The full lanes are CI's.
