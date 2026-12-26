# Session 5389 — Enter before the results, and typing on

Enter in the `[[` picker while its results load, then more typing: the Enter was dropped and `[[Quick and` stayed text. The maintainer's answer was that the link still goes in, where Enter was pressed, with the later text behind it.

**The hold moved from the popup to the text.** `suggestion-renderer.ts` still holds the key while the query stays as it was. Typing on changes the query and TipTap drops its lookup's answer, so `holdPick` in `picker-plugin.ts` keeps the promise of the query the key was pressed on, and follows that text with the tracking a typed `[[Name]]` already had. While it is pending no picker opens on it, which is what closes the popup at the first character typed after it.

**A picker's command writes at the caret**, which has moved on. The command runs with a chain that starts back at the query, its transaction is captured, and the caret goes out in the same dispatch: in two dispatches the caret passes through the query, and a second picker open further on closes.

**In the block editor the first Enter never reached the picker.** The popup is hidden until its first results, and the block's keys looked for a visible one, so Enter split the block and Tab indented it. They ask the picker now. The unit tests drive the editor without the block's keys and were green; the bridge spec found it.

**What takes the pick back:** Escape or a click outside before more is typed, an edit to the query, closing the brackets by hand (that is the typed link), leaving the block or the editor. Then the text is what was typed. No match and a failed load leave it too.

**`[[…]]` and `((…))` match from the last opener.** The rules matched from the first one, so `[[Qu`, Enter, ` and [[Welcome]]` made a page named `Qu and [[Welcome` and the pick was lost with it. The independent review found it.

**A caret moved in front of the query keeps the pick**, as one moved behind it does (also from the review). Right in front of it, the caret must not be mapped through the pick, which would carry it behind the link.

**`/` is left alone.** Its list is there at once, and its commands act on the block and the caret rather than write a token. `#word` typed right behind a pending `[[Quick` is not read as a tag until the link is in, since it could still be the page's name.

The reds:

- `npx vitest run src/editor/__tests__/held-pick.test.ts` before the change: both editors, Enter and Tab, read `see \[\[Quick and`.
- The same file's *before the first results, the popup still hidden* before the block keys asked: the block split, or indented.
- `PW_PORT=5291 just e2e-bridge e2e/suggestion-keyboard.spec.ts -g "Enter pressed before"` with `holdPick(cfg, range, fetched),` replaced by `() => {},`: both modes keep the popup open on `[[Qu and more`. With the `isOpenPickersPick` line gone, block mode reads ` and more` in a new block.
- *closed by hand after the pick is a token of its own* and *goes in when the caret has moved in front of it*, in the same file, before those two fixes: the text stays, or one junk page is made.

Ran: vitest on `src/editor` and `src/components`, the picker, tag, link and Enter specs on the mock and the bridge, and the mutants of the changed lines. The browser specs the change can reach are nearly both whole lanes, which CI runs. An Android keyboard's Enter is covered by its `beforeinput` event only.
