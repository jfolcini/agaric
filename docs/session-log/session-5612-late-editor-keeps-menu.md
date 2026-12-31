# Session 5612 — an editor that comes late leaves the focus with whoever uses it

`main` went red in run 52858221631: `e2e/references-filters.spec.ts` pressed a row of *Add filter* on a page without text, and the menu had closed. The trace showed why. Such a page opens with its first line being edited, and the editor of that line loads after the page is on screen. *Add filter* was opened in between; the editor arrived, took the focus, and a menu that loses the focus closes. In the same way a title being typed lost its keys to the line below.

The editor that arrives now looks once, before it mounts the waiting line. When the user is in a field or an open menu that did not ask for the line, the edit ends, as a blur would have ended it, and the line is opened by the next press or Enter.

A first version kept the line "being edited" and only left the focus alone. The reviewer found what that breaks: Enter in the title asked for a line that already counted as open, so nothing took the caret and the words typed next were lost. Ending the edit has no such state, and needs no change in `focusSoon` or `useFocusOnMount`.

The emoji picker is a field too, but it writes into the waiting line, so it does not count as elsewhere (`data-editor-portal`, as for a blur). The reviewer found that by an existing spec, `e2e/insert-emoji.spec.ts`, which runs on the bridge only.

Page mode had the same fault, by three ways: the caret block mode left, a block focused for it, and an empty page. It now places its caret and leaves the focus alone.

The tests hold the editor's file back in the browser. One of them holds the other side: with nobody elsewhere the line still gets the caret.
