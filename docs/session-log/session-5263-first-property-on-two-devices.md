# Session 5263 — A block's first property or tag from two devices are both kept (#7838)

Two devices that each gave one block its first property, or its first tag, before they met ended with one of the two. Each made its own Loro container under the block's key, and one replaced the other whole. `put_property` and `apply_add_tag` now take the map with `ensure_mergeable_map`, as page aliases and attachments do.

The two-line change the issue names is not enough alone. Deleting the key of a mergeable map only hides it, and the next write brings it back whole, so a page that left a space and returned got back a property deleted in the meantime. `apply_purge_block` now empties both maps before it drops their keys, as it already did for aliases and attachments.

Decisions:

- **A map in the older form is kept.** `ensure_mergeable_map` refuses a slot that holds a regular container, so both writers still read the slot first and write into what is there. No migration: replacing a container is itself a lossy concurrent write.
- **One device with a map in each form.** If one device made its map before the update and the other after it, out of contact, one of the two still wins whole. Both devices agree on which, and later writes merge. It is the old loss, once per such block.
- **`ENGINE_FORMAT_VERSION` stays 10.** An older build reads a mergeable map, but its purge hides one without emptying it, so the two must not sync. The last release, 1.0.12, is on 9, so the handshake already turns it away. Had 10 been released, this would have needed 11.
- **`seeded.rs` is unchanged.** Its geneses hold regular property maps, but every device imports the same committed change, so they share one container. The name's `insert_container` is meant to replace. The test that compares the recipe with the bytes compares values and still passes.
- **The other `insert_container`** is a new node's text, whose parent map belongs to that node alone.

`docs/features/sync.md` named a limit with the same cause: a block both devices gave its first tag or file could go with a page one of them purged. That no longer happens, and the line is gone.

Red first, `cargo nextest run -p agaric-engine -p agaric --lib -E 'test(7838)' --no-fail-fast`:

| Test | Red |
| --- | --- |
| `first_properties_set_on_two_devices_are_both_kept_7838` | `[("kind", "book")]` for `kind` and `stage` |
| `first_tags_added_on_two_devices_are_both_kept_7838` | one tag for two |
| `first_writes_after_both_devices_moved_the_page_are_all_kept_7838` | `[("kind", "book")]` for `kind` and `stage` |
| `a_first_tag_or_file_both_devices_added_keeps_the_block_7838` | the block gone (`None`) |
| `a_purge_reaches_the_maps_two_devices_first_wrote_7838` | `["stage"]` for `kind` and `stage` |
| `a_property_deleted_while_the_page_was_away_stays_deleted_7838`, without the purge's `clear` | `kind` back beside `stage` |
| `a_purged_block_that_returns_has_none_of_its_old_properties_or_tags_7838`, without the purge's `clear` | `["kind", "owner", "stage"]` for `["owner"]` |
