# Session 5631 — The stores' pictures go up with a release

The maintainer asked for the pictures of the Snap Store's and the Microsoft Store's pages to go up with each release instead of by hand. They are now in `packaging/stores/`, taken again on `main`, and their order and captions stay in `packaging/msstore/listing.md`. AppImageHub needs nothing.

Decisions and traps:

- The `msstore` CLI knows no captions: its image model has no description, so nothing sent through it can carry one. `scripts/msstore-pictures.mjs` therefore talks to Microsoft's API itself, as a step after the texts, so that it can fail alone and leaves a draft that can be sent.
- A draft takes one archive. The CLI uploads one with the package, so the pictures' archive holds the package too and replaces it.
- Microsoft's API gives no hash. A picture goes up as `<name>-<hash>.png`, and one the Store holds under that name is not sent again. Whether the API still says that name after certification is only seen at the release after 1.2.0; if it does not, each release sends the same four pictures again, which does no harm.
- The Store checks the pictures only when the submission is sent. If it refuses that one, the job makes a new draft without them and sends it. It goes by the status that `msstore submission poll` prints, not by exit codes: `poll` ends with 0 at the first error the Store names, before the status says `CommitFailed`, and `publish` and `poll` can both fail on a submission the Store took, which a new draft would withdraw. The CLI prints that status to stderr unless it gets `--output-stream stdout`.
- `snapcraft` sends no screenshots either. `scripts/snap-pictures.mjs` binds the login as `pymacaroons` does; its test holds a triple made with that library.
- The Snap Store's `PUT` removes what its `info` leaves out, so the icon is always named. The shape of `info` (a bare array, in the page's order) is the one Canonical's own web front end sends.
- The Snap Store part is a job of its own, `pictures`. After a build-only run from `main` it only lists, which is the check of the login before a release and needs no new input.
- The month, agenda, graph and search pictures and the animated demo are gone from `just pictures stores`: neither store shows them.

What ran: the scripts' tests, with each of nine mutations red on the assertion it should break (a tenth survived because a fixture was compared with itself, which is fixed); the send step's own shell with stand-ins for the CLI and the script, in eleven cases; `just pictures stores`; typecheck; the hooks over the changed files. Nothing was sent to a store from this branch: both logins work only from `main`.

The independent review found that the send step went by the CLI's exit code (it could miss a refusal and could withdraw a submission the Store had taken) and that two texts said a list run proves the Snap Store login may upload. Its second look found that the first fix read an empty file, because the stand-in for the CLI printed to stdout and the CLI prints to stderr. All are fixed, and the stand-in prints where the CLI does.
