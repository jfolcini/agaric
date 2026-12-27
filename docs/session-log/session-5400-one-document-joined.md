# Session 5400 — one document, all seven steps on `main` (#7901)

- The steps of sessions 5331 to 5399 are on one branch with `main` merged in. `carry_writes.rs` and the second copies of a page that #7957 still had to raise "last edited" for went with the documents per space; its page-id rebuild, its tag removal and its tests stay.
- #7957's integrity check now ends every pull of the two-device tests, those of the random histories included. It found one fault: a block kept from a purge took its new page before the rebuild that raises "last edited" ran, so that page kept its old time.
- `AGENTS.md` invariant 2 has the wording the maintainer approved.
- Its test `an_alias_added_while_a_peer_took_the_page_out_claims_nothing` went: a page no longer leaves the document for another space, and one purged elsewhere stays in the Trash with an alias the purge had not seen (`a_write_on_a_page_that_is_gone_brings_it_back_7901`).
