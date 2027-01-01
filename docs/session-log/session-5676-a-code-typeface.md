# Session 5676 — A code typeface

Set out to give code the choice of typeface that notes have (#8310): *Settings › Appearance › Code typeface* with System, JetBrains Mono and *Other…*, for this device.

## Decisions

- One preference, `agaric:code-font`, holds the face and the typed name, so the name is still there after a look at another card. System is the default and is stored as `default`.
- `useCodeFont` sets `--code-font` on `<html>` and `--font-mono` reads it. Setting `--font-mono` itself inline would have beaten *Custom CSS*. Today's stack is now `--font-system-mono`, the end of every pick, so the generic `monospace` (GNOME's own font, #8269) is always last.
- A typed name goes into CSS as a quoted string through `CSS.escape`. happy-dom does not read CSS escapes, so the browser specs are what checks it.
- *Other…* is not shown on Android: nobody installs fonts there, and the monospace it has is what System gives.
- JetBrains Mono 5.3.1, upright and italic, since code in italic text is italic. Nothing of it is read until code is drawn in it or its card is on screen.

## Checks

Red first: the vitest cases in `AppearanceTab`, `settings-index` and `main-boot-error`, and the three new Playwright tests (two in `settings-appearance.spec.ts`, one in `custom-css.spec.ts`), failed for want of the setting. With `CSS.escape` taken out (`just falsify`), the typed-name spec goes red on the name with quotes. The bundle budget passes unchanged.

The review found two reds `just check-fe` cannot show: a `JSON.parse(…) as` the manual-stage `json-parse-cast` hook refuses, and `settings-phone.spec.ts`, which lists what a search for "font" finds. Both are fixed, and the README and the two comparison pages name the code typeface.
