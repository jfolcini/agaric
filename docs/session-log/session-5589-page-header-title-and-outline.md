# Session 5589 — page header, title and outline

Asked: #8052, its second heading, but for the outline as a guide beside the text, which is large.

## What changed

- **By keyboard.** *New page* walks from the title to the similar pages; the icon search and the page's tag picker mark what Enter takes, and the arrows move the tag picker's mark.
- **Outline.** The arrows walk the headings, *Open outline* is in the palette, and a page without a heading says how one is made. *Collapse all headings* and *Expand all headings* are in the page menu and the palette, in blocks and as one page.
- **Properties** shows a page's own state, priority and dates while they are set. One taken away can be had back from the message, as any property on `main` now.
- **A move to another space** has *Undo* in its message: `move_blocks_to_space` answers with its operations, those of the removed properties among them.
- **Right-to-left titles** read in their own direction, and the line under a title ends where the text does.
- **Path.** It ends at the folder the page is in, and a middle click on a folder that is a page opens it in a tab behind.
- **Title.** Emptied, it says *Untitled*. Ctrl+B, I and U do nothing in it, on any keyboard layout.
- **Tags and aliases.** The plus says *Tag* while there is none; an alias that is the title or one there already says so.
- **Pages inside**, with their number, was *Pages tree*.
- **Words** are counted at the foot of the page menu, for a selection in one block and for selected blocks.
- **Focus mode** keeps a third of the window under the caret.
- **Turn into › Page** makes a page of a line, what is under it and what it hides while folded, and leaves a link. One Undo brings it back.

## Traps

- A closing palette gives the caret back to its block a task later, and a focused block opens every fold over it. Folding from the palette has to move the caret to the heading first; from the menu nothing gave the caret back, so the first test, which used the menu, passed.
- `PropertyRowEditor` keeps what was chosen until its value changes. A write that is refused changes nothing, so the row has to be given the new value for as long as the write runs.
- `get_properties` does not list the state, priority and dates: they are columns of the block.
- A line that is only a link, an equation or a picture has no words for a title, whatever marker stands before it: the test has to look at the text without the marker.
- `create_page_in_space` answers with the page that has the title already, so a line named like its own page came back as its own target.
- Two taps at one spot within half a second are a double tap to Chromium, also when a menu closed between them. The menu's new last line moved a row to where `page-mode-touch.spec.ts` tapped next, and the caret stayed at the top of the page. The test taps the start of the line now.

## Checks

- Each new test was shown red by breaking the code it covers.
- In a production build, over all rounds: up to 52 specs on the mock and 75 on the real commands in one run. The last run, on this branch with `main` up to #8127 merged in: 35 specs on the mock (483 passed) and 23 on the real commands (393 passed). One before it, with `main` up to #8167: 25 (277 passed) and 37 (377 passed, one red: `property-datetime.spec.ts`, whose code this branch leaves alone; 20 of 20 when repeated).
- The new and changed browser tests 20 times each with four workers: 160 of 160 on the mock, 140 of 140 on the real commands.
- Two reviews, one for each half. The first found the palette's fold doing nothing while the section was written in, a state shown after its change was called off, and *Expand all* closing a list that a jump had opened. The second found that *Turn into › Page* made pages of equations, links and a line with its own page's name, left a folded heading's section behind and gave no reason for a refused name, and that Ctrl+B still painted a title on a Cyrillic layout. All are fixed and tested.
- Not checked: a real screen reader, a real phone, WebKitGTK and macOS.
