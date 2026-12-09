# Session 4734 — Dependabot's Radix group matches the package the app uses

The app depends on the `radix-ui` package, which pins every `@radix-ui/*` primitive at an exact version. Dependabot's `radix-ui` group and its security mirror still matched `@radix-ui/*`, so they matched no direct dependency. A Radix bump would have landed in the `minor-and-patch` catch-all with unrelated packages, where a UI regression is harder to trace. The first one is due once radix-ui 1.8.2–1.8.4 clear the 7-day cooldown (Dec 11–14).

## What changed

- `.github/dependabot.yml`: both groups match `radix-ui`, and the comment describing the group says why it exists.
- `AGENTS.md` § Coupled Dependency Updates: the React peers list names `radix-ui`. The "every `@radix-ui/*` on one major" rule is deleted, because the single package pins every primitive itself. The maintainer approved both edits.
- `.github/PULL_REQUEST_TEMPLATE.md`: the same two claims, fixed the same way.

## Checks

- `git grep '@radix-ui'` outside session logs and the lockfile shows only paths under `node_modules/@radix-ui/`: the `ui-radix` chunk rule in `scripts/vendor-chunk-groups.ts`, the drift test, and comments citing a primitive's source. Those still hold, because the primitives install there as the umbrella's dependencies.
- `prek run --files` on the changed files.
