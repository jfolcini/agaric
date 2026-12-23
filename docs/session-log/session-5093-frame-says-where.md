# Session 5093 — The tabs and the sidebar say where you are

Third of the three PRs of #7610, built first: PR 1 changes `PageHeader.tsx`, which #7617 has until it is in.

With tabs open, going to Journal, Tags or Pages left the last page's tab looking open. It lies on the strip now like the others, its name in ink after a dot: the place to return to. On an open page the sidebar marks its bookmark, or *Pages*; it marked nothing before.

## Decisions

- **Bookmarks folded away** count as no bookmark: *Pages* is marked, or nothing would be.
- **`aria-selected` stays** on the tab, and `aria-current="page"` goes with the sidebar's mark.
- **In forced colours the mark goes too.** The independent review found the outline of a selected tab still on the one left behind; `data-elsewhere` takes it out of that rule.
- **On an open page *Pages* has `aria-current="true"`, not `"page"`.** The list is on screen only with `"page"`; the real-app specs, whose helper opens *Pages* unless it is current, showed the difference.
- **The review tour had no tabs at all.** It has two shots of them now, last in their scene because the second tab stays.

## Seen red

The new tests without the change; and by `just falsify` against `src/components/layout`: the mark on another view, without a bookmark, with the bookmarks folded, on the page below in the stack, on every bookmark, and either half of the mark missing. In forced colours: the outline, and the border.
