# Session 5080 — a colour is written once

The `src/index.css` half of PR 9 of the design-system sweep (#7602).

- Five tokens held the same value as another in every theme, so they follow it in one rule: card, popover and sidebar text follow `--foreground`, `--secondary` follows `--muted`, `--sidebar-accent-foreground` follows `--accent-foreground`. The rule names each theme's class, because the theme cards in Settings wear one inside another theme. In a custom stylesheet, `--foreground` now reaches cards, menus and the sidebar too.
- The six text colours of the coloured highlights were `--highlight-foreground` in every theme.
- History's labels are neutral chips with a coloured word, as Spore print had them already; *Deleted* keeps its red fill. The words take the callouts' colours, so `--op-create`, `--op-edit` and `--op-tag` are gone, and `--op-move` is the one colour of *Moved*.
- A repeat is a neutral chip, as a later date is. `--indicator-repeat` is gone.
- The `--text-*` and `--leading-*` values that repeated Tailwind's own are gone, and so is a card rule whose part no longer exists. The light preview card in Settings › Appearance held on to desktop's 24 px on a phone, because the rule named its class too; it is 20 px now, like the rest of the phone.
- The task row's date popover no longer repeats the width limit `PopoverContent` sets.

Reds, on `theme-contrast.test.ts`: *Moved* in One Dark Pro at `oklch(0.7 0.14 300)` fails "History label in --op-move"; `--sidebar-accent-foreground` following `--muted` instead fails every theme's sidebar rows.
