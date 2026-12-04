# Session 4658 — README screenshots and a privacy badge

The stores ask for a privacy policy; `PRIVACY.md` already exists, and the store listings and `docs/BUILD.md` point at it. GitHub gives a repository tab only to README, CODE_OF_CONDUCT, CONTRIBUTING, LICENSE and SECURITY (`GOVERNANCE.md` sits at the root with no tab), so the README's badge row links the policy instead.

The README now shows four desktop and four phone screenshots, each in a different theme. They come from a one-off Playwright script on the browser mock: it purges the mock's seed pages, writes demo notes through the mock's commands, sets `theme-preference`, and shoots at 1280×800 and as a Pixel 7. The images are downscaled and quantized to 256 colours.

On the mock, the desktop agenda showed a tag created after boot as its shortened id (`#00000000...`) until the journal's task panel had rendered it; the phone agenda showed the name. Not checked on the real backend, where tags usually exist before boot.

1.0 has been cut, so the README, SECURITY.md and both comparison pages no longer call Agaric pre-1.0. SECURITY.md's supported-versions table names the latest tag in place of `0.1.x` and drops the "policy TBD" row for 1.x.

Suites run: `prek` on the changed files.
