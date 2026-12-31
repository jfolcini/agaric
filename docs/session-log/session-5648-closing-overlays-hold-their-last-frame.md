# Session 5648 — a closing overlay holds its last frame

A closing dialog or menu came back at full strength for a frame or two in the packaged Linux app (WebKitGTK): tw-animate-css's `animate-out` fills `none`, and Radix removes the node only on `animationend`. One base-layer rule in `src/styles/motion.css` fills forwards on `[class*='animate-out'][data-state='closed']`. Radix Presence sets the same fill itself, but only inside its `animationend` handler, which is after the frame.

Traps: the class string of an open overlay holds `data-[state=closed]:animate-out` too, so the selector needs the `data-state`. The flash did not reproduce in WebKitGTK 2.52.6 under Xvfb (software compositing), neither in a bare page nor in the app, so the basis is the filmed report and a live trial in the packaged app of a wider selector, without `data-state`. The shipped selector has not been tried there.

Red: `npx playwright test e2e/windows-close.spec.ts -g "holds its last frame"` without the rule (`Expected: "forwards"`, `Received: "none"`); with `[data-state='closed']` dropped from the selector the open-state assertion fails instead.

Ran: `windows-close.spec.ts` and `motion-speed.spec.ts`, typecheck, and the phone sheet, drawer, suggestion popup, space switcher and shortcut sheet specs. `just e2e-related` picks every e2e lane whole for this CSS file, which is left to CI.

Review: three findings, all fixed here (how the e2e run was worded, what the live trial had covered, a second copy of `holdExits` in the spec).
