# Session 4629 — same-page anchor links from every Open link

The user's desktop log showed a `#heading-slug` link handed to the system opener, which refuses it. `heading-anchor.ts` (from cd393f311) already scrolled for a plain click in reading mode and Ctrl+click in the block-mode editor. Two paths still sent the link to `openUrl`:
- **Page mode's link bubble.** *Open link* called the opener. Ctrl+click found nothing either, because page mode has no `li[data-block-id]` rows to search from.
- **The block context menu's *Open link*** on a link inside either editor called the opener, so the user saw an "action failed" toast.

**Fix:**
- Page mode's editor is marked `data-anchor-scope`, so `scrollToAnchor` searches its document; that fixes Ctrl+click there.
- The bubble's *Open link* scrolls instead of opening for a `#slug` link.
- The menu's *Open link* finds the clicked block's row, or its node in page mode, at click time and scrolls from there.
- A slug that matches no heading now logs a warning instead of doing nothing silently.

**Not fixed:** the same two *Open link* buttons pass `attachment:<id>` links to `openUrl` too. That was found by reading the code and not run.

**Ran:**
- vitest over the touched tests and the neighbouring link, renderer and page-mode suites, each new test shown red first;
- `npm run typecheck`, oxlint, oxfmt;
- `e2e/page-mode-bubbles.spec.ts` (new test red at `toBeInViewport` before the fix) and the existing external-link, link-action, touch-menu and Markdown-link specs.

Falsified: removing `data-anchor-scope` reddens the e2e test; dropping either half of the menu's element lookup reddens only its own mode's test.
