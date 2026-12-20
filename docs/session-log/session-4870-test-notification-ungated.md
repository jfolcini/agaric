# Session 4870 — Send test notification works with reminders off

Reported from a Pixel 8 (Android 17, 1.0.10 release): "Send test notification" was grayed out although the OS permission was granted. Cause: the button was `disabled={!enabled || testing}`, gated on the *Remind me about due tasks* switch, not on the permission; the hint under it ("Enable notifications above") read as the permission. The test checks the OS notification path, which the switch does not touch, so the gate and its hint (`notifications.testDisabledHint`, all locales) are gone. The reminder time stays gated on the switch.

**Ran.** `npx vitest run` on `NotificationsTab.test.tsx` and `src/lib/i18n`; the new "works with reminders off" test shown red by restoring the gate (`scripts/falsify.mjs`). `npm run typecheck`, oxlint, oxfmt. Playwright `e2e/settings.spec.ts` Tasks & reminders tests on the mock. No device check: the phone was not reached from this session.
