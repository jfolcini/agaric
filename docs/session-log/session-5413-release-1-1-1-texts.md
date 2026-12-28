# Session 5413 — The texts for 1.1.1, and `just` 1.60.0

The Microsoft Store listing says what is new in 1.1.1, in its four languages. The entries are what a person notices since 1.1.0, with the update note first: a device with 1.1.1 does not sync with one that still has 1.1.0 or older, because the engine format changed with one document per vault (#7901).

`just` moves to 1.60.0: the `stale-pins` lane went red once that version was past the seven-day cooldown. The four sha256s are the ones in the publisher's own `SHA256SUMS`, and the new version reads the `justfile` to the same dump as the old one.

A comment in `scripts/file-fuzz-findings.mjs` still described the mutation filer's parent issue, which #7979 removed.
