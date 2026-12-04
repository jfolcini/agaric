# Session 4665 — the settings section header lines up on a phone

On a phone, a Settings section's header row (Back arrow, then the section's name) sat indented from the section's text. The row starts on the text edge, but the ghost Back button centres its icon in its box, 12 px in on touch, where the button is the 44 px target, and 8 px in with a mouse. The button now hangs that padding outside (`-ml-2 coarse:-ml-3`), so the arrow's box starts on the text edge, where the phone header's menu icon starts, and the section's name lines up with the header's title.

`e2e/settings-phone.spec.ts` checks the arrow's left edge against the first label's, on a touch phone and in a narrow window with a mouse; each fails with its own offset removed (20 and 24 px against 16).

Suites run: `just check-fe`; the settings and phone-layout Playwright specs (`settings*`, `phone-view-headers`, `phone-header-bar`, `phone-content-edge`, `phone-touch-targets`, `icon-button-sizes`, `view-header-width`, `mobile-overflow`, `views-axe`, `narrow-desktop`). `just e2e-related` selects most of the Playwright lane through the view's `@pages @settings` tags; CI runs it.
