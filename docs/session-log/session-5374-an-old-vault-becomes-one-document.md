# Session 5374 — an old vault becomes one document (#7901)

- At the first start each device joins the documents of its spaces into the vault's document, alone and from their whole history. Every operation is taken over with its time; only names change, each a function of the old name and the space: the writer ids, the roots of the per-block maps, and the keys of the property definitions and of the documents' own marks. So devices that convert weeks apart, each with work the others lack, end with the same operations.
- Nothing is written, so nothing can win over a change another device has not sent.
- A page's space is read off its writer id and the time of its last old move until it moves again. No field was added for it.
- A new writer id keeps the order of the old ones. The first version hashed them, and since Loro settles by that order what two devices did at once, most vaults with one such spot would have refused to convert. The random histories had only ever used three device names; they now draw them.
- An older version could leave two copies of a page in one document. They are merged before the join, so the comparison sees the page once. Copies that two devices had put above and below another page no longer stop the sync.
- Recovery of a lost `blocks` table runs before the conversion and reads the old documents joined, without saving them.
- The joined document is compared with the old ones, block by block, before it is saved. A difference stops the start with a message and leaves the vault as it was. It is saved in one transaction, so a kill starts over.
- The old documents stay in the database under their old keys. The rows written since their last save are folded into them, and what a broken-off sync had left is joined, also for a space that has no document yet.
- The seeded spaces of a new vault go through the same join, so a new device and a converted one share the two blocks.
- Known limit: when one device moved a page before it converted and did not sync, and another wrote on that page after its own conversion, the page keeps the moved copy and that writing is not on it. Step seven takes that writing out of the old move again (`removals.rs`, session 5376), so no advice to sync first is needed.
- Known limit: a vault that skips from before 1.0.4 and was killed after a sync had sent changes and before they were saved replays them after the conversion, under a new writer id. Once the devices meet, words typed in that moment are there twice. Starting any version from 1.0.4 on once before the update prevents it.
- The rows are not compared: the conversion writes none, and a row that already differed from its document would stop a start that loses nothing.
