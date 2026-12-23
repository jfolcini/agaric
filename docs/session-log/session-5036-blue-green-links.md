# Session 5036 — blue-green links

Second of three PRs for #7593. Links, page links and block references are blue-green in Light and Dark instead of violet, which read as already visited. Under more contrast every theme takes the same hue, a step stronger.

## Decisions

- No new token: `--color-link` and `--embed-rail` already follow `--block-ref-foreground`.
- The *link text on the page* row in `theme-contrast.test.ts` measured another token. It gave way to a table that reads the link's own colour on every ground note text sits on, canvas colours included.

## Seen, not changed

One Dark Pro's own violet link is 4.39–4.43:1 on hovered rows and table headers, and under 4.5:1 on some callouts and coloured cards. The issue leaves the other four themes their link colour.

## Reds

`npx vitest run src/lib/__tests__/theme-contrast.test.ts` with the old values: the eight hue rows fail (Light, Dark, and all six themes under more contrast), the link still violet.
