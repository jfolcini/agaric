# Session 5489 — The keys right after a pasted picture are heard

Found while looking at the red run 52676463824 on `main` (`e2e/removed-picture.spec.ts` › "goes when its paste is undone after a split of its line was"). #8101 fixes the fault that run showed. The same test failed in two more ways:

- With an idle machine, Enter right after the paste made no new line, in about one run of four. A paste that carries only a file is one ProseMirror cannot read, so it moved the focus to a hidden box for 50 ms to catch what the browser would paste there, and the keys pressed meanwhile were lost. The block editor now answers that such a paste is taken, as page mode already did.
- With a busy one, the split came more than half a second after the paste and so was an undo step of its own. The test stopped pressing undo once the text was back, one step before the picture's file goes. It looks at the file too now.
