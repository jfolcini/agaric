# Session 5561 — Eight crates, each at least a week old

Dependabot's #8162 moves eight crates inside their minor and patch lines, but its lock takes `pxfm` 0.2.5, which was two days old; its text says 0.2.3. The seven-day cooldown in `.github/dependabot.yml` decides which version Dependabot proposes, and `cargo update` then resolves a crate we only get through others (`moxcms` asks for `pxfm`) to its newest. `zune-jpeg` went the same way, to a version that is old enough.

This takes the same updates with `pxfm` at 0.2.3 (`cargo update -p pxfm --precise 0.2.3`). Every other version was published by 23 December.
