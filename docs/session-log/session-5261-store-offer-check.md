# Session 5261 — The watchdog asks what the Microsoft Store offers

The Store listed 1.0.12 but offered it to no Windows PC, and no run said so: a green or red `publish-msstore.yml` tells what was submitted, not what a user can install. In the public catalogue, the availability of the full product (SKU `0010`) whose actions include `Purchase` and `Fulfill` allowed only `Windows.8828080`; the apps it was compared with have `Windows.Desktop` there. The likely cause is an unticked *Windows 10/11 Desktop* box in Partner Center, which only the maintainer can see and change.

What shipped: a `microsoft-store` row in the watchdog's report (`classifyStoreOffer` in `scripts/check-workflow-liveness.mjs`), filed in the same tracking issue as the workflows, and the box named in `docs/BUILD.md` § Microsoft Store.

Decisions:

- The Store must have the newest release that is older than five days, not the newest release once it is five days old. Releases often come closer together than that, and each would have restarted the wait. Five days is Microsoft's three business days of certification over a weekend.
- A request that fails or an answer it cannot read makes this row `unreadable` instead of throwing, because a throw loses every workflow's verdict too.
- The Snap Store is left out: its catalogue has shown no such gap.

Red first: `node --test scripts/check-workflow-liveness.test.mjs`, with `just falsify` once per condition (the actions, the platform, the version comparison, the five days, drafts, the unreadable answer); each reddened the test for it. On the live answer of 2026-12-24 the script prints `RED microsoft-store: not-offered`; the same saved answer with `Windows.Desktop` added gives `success`.

Ran: both watchdog node test files, `npm run typecheck`, oxlint on `scripts/`. The scheduled run itself has not happened yet.
