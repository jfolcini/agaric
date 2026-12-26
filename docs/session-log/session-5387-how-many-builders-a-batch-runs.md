# Session 5387 — How many builders a batch runs at once

The `batch-issues` skill said "up to 6 builders at once" for every session. In a cloud session that held approved work back for no reason: builders there are subsessions with a container each, so they share neither memory, disk nor a lock. The maintainer asked for the line to tell cloud and local sessions apart.

A cloud session now starts every item whose files no other builder owns. What stays shared is CI, and the cap of 10 open PRs already covers that. A local session keeps the 6, because its builders are worktrees on one machine.

Docs only; no suite was run.
