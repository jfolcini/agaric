# Session 4924 — themes, contrast, forced colours, fonts and screen reader names

A sweep of checked defects in how the app looks and what a screen reader hears. Each fix starts from a test that is red on `main`'s source.

## What shipped

- **Contrast.** In Solarized Dark, One Dark Pro and Solarized Light, body text was no stronger than muted text; it now leads by a stated ratio in every theme. "Increase contrast" lowered contrast in dark themes, because its `:root` block also matched them; it is `:root:not(.dark)` now. Tag colours mix toward one `--tag-ink`; Dracula's destructive, the due-today chip, the sidebar ring, space initials and the edges on dark popovers each reach their ratio.
- **Mermaid.** Pie, git, mind map and timeline cycle the accents instead of deriving from the node fill.
- **Forced colours.** What is selected, pressed or on is outlined in `Highlight`; the keyboard's ring on it is `CanvasText`.
- **Fonts.** Inter's real italic ships; KaTeX ships woff2 only.
- **Controls.** Checkbox corners stay 4 px whatever `--radius` is, an off switch is outlined, the × on a filter chip is 24 px.
- **Names.** A block's handle and checkbox are named with the block's text, a result list by its page, and the page title is a heading.
- **Graph.** A fresh layout is fitted at its first frame, and again when it settles unless the view was moved.

## Review

One reviewer, five findings, all fixed: two tests in `forced-colors.spec.ts` raced with focus (the Pages search box takes the arrow keys, and two arrows were sent back to back); the checkbox's name in an embed, the reset of the early fit and two forced-colours rules had no test; and the graph's warm-up grew with the graph, so it now has a budget of node moves.

## Traps

- The Graph view fetches twice as it opens. The second set can reach the worker before any positions have reached the view, and an update always started warm; once a first layout started cold, the two came out different and the view was fitted to the wrong one. An update without positions starts cold as well. Only the bridge showed it: a spec on `REAL_BACKEND_SPECS` does not run on the mock.
- Under forced colours a transparent border is painted in the text colour. Without the rule on unselected tabs, every tab but the chosen one is underlined.
- A block's handle named by its row wrapper took in an attachment's preview, buttons included. The name's target is the text element alone, static or edited. `getByRole('button', { name: 'Italic' })` matches substrings, so a spec that types a control's name into a block needs `exact`.
- `theme-contrast.test.ts` had read the wrong high-contrast block and lacked the failing pairs. It now reads the selectors it claims to.
- Forcing colours keeps a fill's alpha, so two computed strings differ where the eye sees one colour. `forced-colors.spec.ts` lays each colour over the ground before it compares.
- `forceSimulation(nodes)` places the nodes as it is built. `startAlpha` read after it always saw a placed layout and started every one warm, so it is read first.
- In `npm run dev`, a page with several Mermaid diagrams shows some as empty boxes: StrictMode renders each twice under one id, and Mermaid removes the first SVG. Older than this branch, and not in a build.
- Two Vite servers over one `node_modules` rewrite each other's dependency cache and serve two Reacts.
