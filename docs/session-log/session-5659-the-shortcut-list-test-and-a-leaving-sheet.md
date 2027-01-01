# Session 5659 — the shortcut list test and a leaving sheet

The smoke test "slides the shortcut list in from the window’s edge, and back out" went red once on a PR that changes only Android (#8276, run 53072737983): `Stale element found when trying to create the node handle`. It waited for the sheet to go with `$(SHEET).waitForExist({ reverse: true })` right after it ended the closing slide, and WebKitWebDriver fails a find whose match leaves the page meanwhile. `expectAbsent` retries such a find, so the test uses it now. The red is that run; the race was not reproduced locally.
