# Session 5609 — Text dropped while the editor loads, a preview closed by Escape, and an undo count that took a pause for a step

Three tests that failed now and then. The app was at fault in two.

- *Text dropped on a page whose editor was still loading was lost.* The line at rest refused the drop until the editor was there, and the browser does nothing with it either. The line takes it now and pastes it once the editor has loaded. `paste-from-programs` *on a divider* and *on a formula, which stays* failed by it, once in 76 runs and once in the CI of #8194. With the editor's code held for 1.5 s they failed 6 times in 10, and with the fix never.
- *Escape in a reference's preview could leave the focus nowhere.* The preview takes the focus after it is placed, and is placed again when its content comes. An Escape between that and the focus gave the focus to the reference and lost it again to the preview, which was closing. It takes the focus in the same step as its place now.
- *`markdown-reveal.property` compared the undo steps of two editors by the clock.* A new step starts after 500 ms, so a pause of the machine between the same key in both gave one of them a step more. The clock stands still in that test.

Each was made to fail on purpose first: the editor's code held back, Escape sent in the gap, and 600 ms put between the two editors.
