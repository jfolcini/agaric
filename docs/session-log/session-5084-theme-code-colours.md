# Session 5084 — code in the theme's own colours

PR 10 of the design-system sweep (#7602).

- Code in Solarized, Dracula and One Dark Pro had GitHub's colours. Five tokens, `--syntax-keyword`, `-string`, `-number`, `-title` and `-type`, take each theme's published palette, lightened or darkened where a colour fell under 4.5:1 on a code block's ground. Highlight.js's own stylesheet is not imported any more.
- In Light and Dark the colours stay GitHub's, but for what five tokens bring together: a type and a class name are amber like a built-in, an HTML tag's or CSS selector's name is red like a keyword, a Markdown heading is purple like a function's name. A quote is muted.
- The rules stand in an order that gives a block the same colours at rest and while it is edited, where `true` in JSON used to change in Dracula.
- When the system asks for more contrast, code takes the inks that mode raises, in every theme.
- Added and removed lines take the callouts' green and red.
- Solarized Light: the space switcher had the sidebar's own colour as its outline. `--input` is darker there. The focus ring and the muted text asked for in the issue were on `main` already, and so was Dracula's *Delete*.

Reds, on `theme-contrast.test.ts`: `--input` at its old value fails "the space switcher has an outline in the sidebar" for Solarized Light with 1:1; Dracula's pink at its published lightness fails its contrast in code. With the code rules in their earlier order, `code-comment-contrast.spec.ts` sees `true` and `null` change colour as the block is edited.
