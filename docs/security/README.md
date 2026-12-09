# `docs/security/` — security review artefacts

This directory holds the structured security reviews that the
OpenSSF Best Practices Silver-tier [`security_review`](https://www.bestpractices.dev/en/criteria/2#2.security_review)
criterion asks for. They are distinct from the **continuous-coverage
tooling** (`cargo-deny`, `clippy`, `oxlint`, `gitleaks`,
`zizmor`, OpenSSF Scorecard, CodeQL), which run per PR or on a
schedule; a review looks at the same surface with a maintainer's
judgement attached.

## Cadence

A new review is filed at whichever of the following comes first:

- a `0.X.0` minor cut, OR
- 12 months since the previous review.

The 12-month window is the Silver criterion's hard limit. The
minor-cut trigger is the practical one — a minor bump usually means
enough churn that the diff-sweep is non-trivial.

## Scope of each review

1. **STRIDE walkthrough** of [`../architecture/threat-model.md`](../architecture/threat-model.md)
   trust boundaries (B1–B6). Each row: is the mitigation still
   load-bearing? Has the threat changed shape? Any new sub-rows?
2. **Diff-sweep** of code added since the prior review that touches
   any of:
   - IPC boundary (`src-tauri/src/commands/`)
   - Sync transport (`src-tauri/agaric-sync/`)
   - Outbound fetches (`src-tauri/agaric-store/src/link_metadata/`,
     `src-tauri/agaric-store/src/issue_status/`)
   - Updater (the `tauri-plugin-updater` integration in `src-tauri/src/lib.rs`)
   - MCP exposure (`src-tauri/src/mcp/`)
3. **Findings disposition.** Each finding goes to one of:
   - fixed in the same review window (commit ref in the report),
   - filed as a GitHub issue (link in the report),
   - documented as Accepted with rationale (Accepted-row update in
     the threat model, link in the report).

## Naming

`review-YYYY-MM-DD.md`. Multiple reviews per year are fine; the date
is just an ordering key.

## What does NOT belong here

- Continuous-coverage tooling output (Scorecard reports, CodeQL
  alerts). Those have their own dashboards in GitHub's Security tab.
- Per-CVE post-mortems for vulnerabilities reported via
  [`SECURITY.md`](../../SECURITY.md) — those become GitHub Security
  Advisories, not files here.
- Speculative threat modelling for unbuilt features — that lives in
  the [`architecture/threat-model.md`](../architecture/threat-model.md)
  "Open questions" section.

## Cross-references

- [`../architecture/threat-model.md`](../architecture/threat-model.md) —
  the document each review walks.
- [`../architecture/ci-and-tooling.md`](../architecture/ci-and-tooling.md) —
  the continuous-coverage tooling each review draws evidence from.
- [`../../SECURITY.md`](../../SECURITY.md) — the disclosure path.
- [`review-2026-05-20.md`](review-2026-05-20.md) — the reviews filed so far
  (one file per review, newest last).
