# Session 5146 — Engine format 10: a build that puts no time on a space move does not sync with one that does

The maintainer's decision on the question #7686 left open: raise `ENGINE_FORMAT_VERSION` before the next release.

Since #7686 a space move stamps `moved_at` on the blocks it brings into a doc, and when two devices moved one page to two spaces the copy moved last is kept: later time, then a time over none. Release 1.0.12 predates that and stamps nothing. Its move carries no time, so an older copy that carries one outranks it, and the old doc's purge then removes the page everywhere. Nothing in the doc is unreadable to either build, so the format is unchanged in shape; the bump exists only so the handshake turns the two away from each other, with the message both already show (*… runs an older version of Agaric. Update Agaric on …*).

- `ENGINE_FORMAT_VERSION` is 10, with its line in the constant's doc comment and in `docs/architecture/crdt-and-recovery.md`.
- **No migration.** The constant's comment says a bump ships with one, so that an older build refuses the vault at the migration check instead of opening it. 1.0.12 ends at migration 0139 (read from the release tag) and `main` already holds 0140, 0141 and 0142, so that check already stops it. The comment now says so.
- **A vault 1.0.12 wrote still opens and syncs.** `reject_unknown_format_version` accepts an older stamp. The stamp is doc state written by a snapshot export, not by a save, so a doc keeps its old stamp until the device next exports a snapshot; nothing reads it but the newer-than-supported check.

Tests, each seen failing:

- `the_last_release_without_move_times_is_turned_away_7586`: a handshake that advertises format 9 gets the refusal frame, and the sink names the peer as the older one. With the constant back at 9 the session ran on to `SyncComplete`.
- `two_devices_open_and_sync_a_vault_of_the_previous_engine_format`: two devices boot from snapshots stamped one format back and sync both ways. With `reject_unknown_format_version` refusing every other stamp, boot stopped.

The refusal in both directions, an initiator ahead and one behind, was already covered by `an_engine_format_mismatch_is_explained_on_both_sides_naming_the_older_6523`, which reads the constant.

Ran: the format, handshake and boot-refusal tests, `just clippy`. Not run: two real builds against each other.
