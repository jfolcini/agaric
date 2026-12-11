# Session 4786 — Code signing policy for the SignPath Foundation application

The maintainer is applying to SignPath Foundation's free signing programme for the Windows builds (#147). The application form requires that the download page mention SignPath Foundation, and the programme's terms require a "Code signing policy" on the home page that names the team roles and the privacy policy. The README now has that section under Install, worded as pending.

The docs that said SignPath was declined (`docs/BUILD.md` § Signing posture, `docs/architecture/ci-and-tooling.md`, `docs/architecture/threat-model.md`) now say the application is pending. The `release.yml` signing step waits for approval.
