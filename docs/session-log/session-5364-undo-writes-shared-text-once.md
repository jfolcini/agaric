# Session 5364 — undo writes a text both devices put back once

Follow-up to session-5335 (#7915), from its two open cases.

**A character came back twice.** The line is `一二三四`. A replaces `三四` and undoes, which writes `三四` as new text. B, which had not seen that, had replaced `二三`; it syncs and undoes. The replay put B's `二三` back beside A's new `三`. `take_edit_back` now joins the two texts where they touch: what both hold is written once. The new text of the other device is never left out for being near, only for being part of the text put back.

**A text too long to save.** The old text and the other device's words together could pass the length limit of a block, and the next save was refused. The undo then puts back the text its edit found, as before #7915.

**Checked** on 1,140 random two-device histories (2,046 undos and redos), before and after: of the 2,034 undos both runs made in the same state, 25 give another text, each without the repeat. 21 results still hold a character twice. In 16 of them the whole old text, which the undo gave before #7915, would have lost something the other device wrote. In 4 the other device had itself typed the character again. In one, eight steps long, the text put back lies inside the other device's; leaving that out would drop the user's own words whenever they occur in the other's.

**Tests.** `what_the_text_put_back_and_theirs_share_is_written_once` with its twin on the browser mock, two histories on two devices, and Ctrl+Z on the real backend, where `Bridge.asAnotherDevices` records an op as another device's.
