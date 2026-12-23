# Session 5084 — code in the theme's own colours

PR 10 of the design-system sweep (#7602).

- Code in Solarized, Dracula and One Dark Pro had GitHub's colours. Five tokens, `--syntax-keyword`, `-string`, `-number`, `-title` and `-type`, take each theme's published palette, lightened or darkened where a colour fell under 4.5:1 on a code block's ground. Highlight.js's own stylesheet is not imported any more.
- In Light and Dark the colours stay GitHub's, with two moves that five tokens bring: a type is amber like a built-in, not red, and an HTML tag's or CSS selector's name is red like a keyword, not green. A quote is muted.
- Added and removed lines take the callouts' green and red.
- Solarized Light: the space switcher had the sidebar's own colour as its outline. `--input` is darker there. The focus ring and the muted text asked for in the issue were on `main` already, and so was Dracula's *Delete*.

Reds, on `theme-contrast.test.ts`: `--input` at its old value fails "the space switcher has an outline in the sidebar" for Solarized Light with 1:1; Dracula's pink at its published lightness fails its contrast in code.
