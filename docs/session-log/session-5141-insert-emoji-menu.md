# Session 5141 — Insert an emoji with a right-click

#7611, part two: *Insert emoji…* in the block menu, in page mode's, in a canvas card's and in a new menu on the page title. Each opens the picker `/emoji` opens, and the pick goes through the editor, so one undo takes it back.

**Decisions.** The clicked place is read as the menu opens, since the open menu can lie over the text. A query or an embed is its whole text, and an equation or a divider has none, so their menus leave the row out. The emoji goes behind selected text, never over it, because a Mac's right-click may select the word under it. A mouse right-click on a canvas card opened nothing before; it now selects the card and opens its `⋯` menu. The webview's own menu cannot be given a row, so the title has one of the app's, with *Cut*, *Copy* and *Paste*; it lacks the system's spelling suggestions. On touch the title keeps the webview's.

**Traps.** Leaving the title saves it trimmed, so a menu that counted as leaving would lose the space typed before what it inserts. A card's menu is the toolbar's, which exists only once a card is selected: the right-click selects it in a `flushSync`. A Mac's Ctrl+click is a press as well, whose release would take the card out of the selection again.

**Tests.** `e2e/insert-emoji.spec.ts` runs on the bridge and is red when the clicked place is dropped in a block, in page mode or on a card, and when the title is saved as its menu opens.
