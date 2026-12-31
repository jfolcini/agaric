# Session 5644: pending notes, and a second address for the pinned Java

- On 31 December Launchpad answered 503 for some minutes, and every Android build fetches its Java from there. The `openjdk` action now takes the two packages from Ubuntu's archive and falls back to Launchpad, under the same sha256s. Both are needed: the archive serves only a series' newest version, and Launchpad keeps the older ones.
- The survivor of #5977 (`leftTheirList` in `page-lists.ts`): in a change over several blocks, a plain block could count as one that had left its list, and be written once for nothing, without a test noticing. The test's change now holds a plain block too. A random test had caught the mutant before, by luck.
- The Microsoft Store workflow's warning about a refused submission said that the Store had refused it, also when it never got there (#8233's review).
- The package list in `e2e-tauri/AGENTS.md` names `xclip`, which the clipboard spec needs since #8242 (the maintainer approved the text).
