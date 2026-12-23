# Session 5029 — a button that is on has one look

PR 7 of the design-system sweep (#7602): `aria-pressed` on a `Button` or an `IconButton` is enough, and the primitive draws it.

- The look is the one the search toggles had: `bg-secondary` with a 1 px line inside the edge in the text colour. It holds under the pointer. In the toolbars, *on* was the same grey as a hover, so *Bold* looked on wherever the mouse was. `toolbarActiveClass` and `TOGGLE_CUE` are gone.
- *Not* in the query builder was red while it was on, like a delete button; the PDF viewer's tools were filled like *Save* beside them; Graph's *Focus on this page* lost its outline. All three take the same look.
- An image's width and its alignment are two `ToggleGroup`s, each a radio group with a name; they were seven buttons that each said *pressed* or not. Choosing the value an image already has writes nothing.
- *Replace* in Search and in find-in-page is `aria-pressed` as well as `aria-expanded`, since it shows its row like the toggles beside it are on.
- The priority button is as wide as its dot and "P1"; the square cut both, which the line round a button that is on made plain.
- The bookmark keeps its filled icon and takes no box: it stands in every row of the page list.

Shown red on the old code: three tests of `Button`, two of the image's toolbar, and in the browser *Bold* that is on beside a hovered *Italic*, which looked the same.
