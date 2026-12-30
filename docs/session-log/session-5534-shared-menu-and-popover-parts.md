# Session 5534 — the shared parts of menus and popovers

Asked: #8057, the 34 lesser findings of the UX review of 1.1.2 on menus, dialogs, the keyboard focus and the screen reader. Fifteen such issues are built at once, so what sits in the shared primitives goes first, in a pull request of its own.

- **A popover has a name.** `PopoverContent` takes `aria-label` or `aria-labelledby` as a required prop, so the compiler finds a box that says only "dialog". It found the ones the review named and more, in the toolbars, the table handles, the bubble, a property's chip and *Copy to space*.
- **A letter goes to its row** in every menu: `moveMenuFocus` takes it, and the page's and the block's menu, which move their own focus, call `rowByLetter`. One letter at a time, no word: the longest menu has about twenty rows. A letter no row starts with stays unhandled.
- **No ring on the row a press opens a menu on.** The issue's fix was a second way to focus the first row, in *Add filter*. The rows leave the ring out while `<html data-pointer>` is set, as `Tabs` does, which covers every menu and gives the ring back with the next key.
- **A button that goes off while it works** takes the focus back once it is on again, if nothing else has it. `loading` and `disabled` alike, since Export sets `disabled` by hand.
- Right-click menus and tooltips keep 8 px off the window's edge, and a right-click menu taller than the window scrolls.
- The × of a dialog and the arrows of a calendar are at full strength while they have the ring, and links to the web, a heading and a file draw it.

## Review

The reviewer found the link to a file still without the ring, and two of the new letter tests asking for rows their menus do not have; both fixed.

## Checks

- Each new test was run against the code before the change and failed on its own assertion.
- `BlockContextMenu.test.tsx` held "no `focus-visible:outline-none`" as a substring, which the pointer's variant of that class contains; it asks for the class itself now.
