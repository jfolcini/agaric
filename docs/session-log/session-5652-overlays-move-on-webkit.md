# Session 5652 — overlays move again on WebKit

In the Linux app (WebKitGTK 2.52.6) side sheets, dialogs, menus and popovers only faded: tw-animate-css 1.5.0 registers `--tw-enter-rotate` / `--tw-exit-rotate` as `<angle>` while its keyframes fall back to a bare `0`, and WebKit drops the whole `transform` over it. Chromium does not. `src/styles/tw-animate-angles.css` registers both as `*` again.

Traps: Tailwind keeps the first `@property` of a name, so the registration has to be imported before the library's; written after it (as in `motion.css`) it vanishes from the built CSS with no warning. Pinning 1.4.0 works too, but npm marks it deprecated. In the real app `getAnimations()` can already be empty when `animationstart` is delivered (the sheet is lazy and its animation lasts 200 ms), so the spec holds the animation with `animation-play-state: paused` and seeks it.

Reds: `just e2e-real e2e-tauri/smoke.e2e.ts` without the registration (`opening` and `closing` both `[0, 0]`); `just falsify src/index.css` swapping the two imports, against `npx playwright test e2e/motion-speed.spec.ts -g "bare 0"` (`"0deg"` for `"0"`).

Ran: the whole real-app lane in the cloud container, `motion-speed.spec.ts`, typecheck.
