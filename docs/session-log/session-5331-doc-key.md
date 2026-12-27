# Session 5331 — The Loro document has a name of its own

First step of one Loro document for the whole vault (#7901). Today each space has a document and the document's key is the space's id, so about a hundred places pass a `SpaceId` and mean a document. Once there is one document, each of them would be wrong without a compiler error.

`loro::doc_key` holds the one answer: `doc_of(&SpaceId) -> DocKey`. The registry, the saved rows, the inbox, the revert log and the sync messages take a `DocKey`. Where a document is really used as a space (its property definitions, its page order, the space stamped on rows), the code says `doc_key.space()`; those are the places that need another answer with one document.

Nothing changes for a vault or a peer: the key is still the space's id, and the columns and the wire field are still named `space_id`.

One test had to change: `engine_reproject_types_values_by_their_spaces_definitions_5841` used a lower-case space id, which a `SpaceId` upper-cases on the way in.
