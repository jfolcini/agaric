# Session 5390 — Which workflow `release.yml` calls ships something

`.github/AGENTS.md` said that the workflows `release.yml` calls restore caches but ship nothing. That stopped being true when `_desktop-build.yml` took over building the desktop bundles (#7951): it builds what ships, and it restores no cache. The sentence now says so. The maintainer approved the wording.

Docs only; no suite was run.
