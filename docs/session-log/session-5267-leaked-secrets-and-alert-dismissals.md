# Session 5267 — What to do when a secret leaks, and asking before an alert is dismissed

Two gaps from a comparison with OWASP's cheat sheets on CI/CD, GitHub Actions, the software supply chain, npm and coding with AI. The maintainer approved both on 24 December.

- `.claude/settings.json` no longer pre-approves dismissing Dependabot and code-scanning alerts (session 3645 added it), and the `batch-issues` skill asks the maintainer before each dismissal.
- `SECURITY.md` § If a secret leaks covers every stored secret and the maintainer's GitHub account; until now only the updater key had steps.

Two steps rest on weaker sources than a vendor's documentation. That a changed Ubuntu One password ends exported Snap credentials comes from a Snapcraft forum answer, which a second person there tested. Where to revoke a `claude setup-token` token comes from a third-party guide, which also collects reports of revoked tokens that kept working, so the step has a check.

Left for later, after 1.1.0: signing the APK with a key lineage, needed only if the keystore is ever replaced.

Ran: `prek run` on the four files, including the link check.
