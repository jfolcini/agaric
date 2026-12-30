# Session 5535 — tokens and stylesheets of #8058

The first pull request of #8058: only what lives in the tokens and the stylesheets, early, because every other session of the parked UX issues reads them. The evidence is in `verified/L3.json`, `L4.json` and `R.json` of `claude/ux-review-2`.

## Built

- **An accent in a light theme** mixes the hovered and the open row from its darkened ink (8 %), not from the colour itself (12 %): amber was 1.06:1 on the sidebar and is 1.12, where Light's own fill has 1.14. Ten per cent, as the issue proposes, put quiet text on slate under 4.5:1 in Solarized Light. A dark sidebar keeps the old mix, and so does Fly agaric's red one by day.
- **More contrast**: the fills of the hovered and the open row come from the ink (12 %, in a dark theme's sidebar 19 %, or its own fill would stand out more), with the page's ink on them, and the open row has a line. Delete in a dark menu had to get lighter for that.
- **One Dark Pro**: the accent at L .37 and the quiet text at .75. The .40 of the issue left quiet text at 3.8:1.
- **Solarized Dark**: `--primary` at L .65, not the link colour in the `link` button: that would have turned every such button blue-green in the default looks for the sake of one theme.
- **The cross of a cancelled task** has the quiet text's colour in every theme.
- **A tag in black or navy** ends at L .75 at least in a dark theme. An engine without relative colours shows the colour of the text around the chip.
- **`--marker-drop`**: bullet, checkbox, grip and chevron stand 0.09 em lower where the notes are in Literata. The gutter's two utilities carry it as padding, so no caller changed.
- **Code on Linux** is in the desktop's own monospace; **messages** follow the Animations setting; the guide says which headings stay larger than the text.

## Traps

- The default of `--marker-drop` stood in `layout.css` at first, which comes after `looks.css`, so it won over Literata's and nothing moved. The browser test passed all the same with a wide limit; breaking the rule showed it.
- Three browser tests hold controls to the middle of the *line*. They ran in Literata, the default, whose letters are lower: they run in Inter now, and a test of its own measures against the capitals in both faces.
- An embed's lines are 4 px shorter than the row its checkbox centres in, so that checkbox already stood low enough and takes no drop.

## Checks

`theme-contrast.test.ts` gained the hovered and open row on their ground in every theme, with and without more contrast, the `link` button on page, card and dialog, and two dark tag colours; each is red on the old values. `gutter-alignment` is red without the drop, `motion-speed` without the toast's rule, `high-contrast-chip-focus` without the line.
- The WebKit test of the gutter (`e2e-tauri/page-mode-reveal.e2e.ts`) holds the marks to the middle of the line too, and was red in CI. It picks Inter now, as its Playwright twins do.
