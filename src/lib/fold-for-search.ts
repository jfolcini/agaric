/**
 * Unicode-aware case-insensitive substring matching for interactive
 * Search / filter surfaces.
 *
 * `String.prototype.toLowerCase()` is not locale-aware and has four
 * well-known substring-match failure modes:
 *
 *  - Turkish dotted I `İ` (U+0130) → lowercases to `i` + combining
 *    dot above (U+0069 U+0307, two code points), so `"İstanbul"
 *    .toLowerCase().includes("istanbul")` returns **false**.
 *  - German eszett `ß` (U+00DF) → lowercases to itself. The historical
 *    uppercase `SS` / `ẞ` never fold back together, so
 *    `"Straße".toLowerCase().includes("strasse")` returns **false**.
 *  - Accented letters stay accented, so users expecting "naive" to
 *    match "naïve" see no match.
 *  - Greek capital sigma `Σ` (U+03A3) → lowercases to the word-final
 *    `ς` (U+03C2) at the end of a word and to `σ` (U+03C3) elsewhere,
 *    under Unicode's context-sensitive Final_Sigma rule, so
 *    `"ΟΔΟΣ".toLowerCase().includes("Σ".toLowerCase())` returns
 *    **false** (`"οδος"` vs `"σ"`).
 *
 * The [`foldForSearch`] helper normalises both sides of the comparison
 * the way an interactive filter UI is expected to behave:
 *
 *  1. NFKD-decompose combining forms (so `İ` → `I` + `U+0307`).
 *  2. Strip combining diacritics (`U+0300..U+036F`).
 *  3. Lowercase the remainder.
 *  4. Fold `ß` → `ss` explicitly (decomposition does not cover it).
 *  5. Collapse word-final `ς` onto `σ`, undoing Final_Sigma — the one
 *     rule in step 3 that depends on a character's *surroundings*
 *     rather than only on the character itself.
 *
 * Step 5 has exactly one ordering constraint: it must run **after step
 * 3**. `toLowerCase` is what *creates* the `ς` the collapse removes, so
 * a collapse placed ahead of it finds no `ς` in `ΟΔΟΣ` at all and the
 * fold still ends in one. The `ΟΔΟΣ` case in the test suite pins that.
 *
 * It is *not* "last or nothing". NFKD can also produce a literal `ς`
 * from a character that was never a plain final sigma — `U+1D6D3`
 * MATHEMATICAL BOLD SMALL FINAL SIGMA decomposes straight to `ς`, in
 * any position, with `toLowerCase` playing no part — and because the
 * collapse matches on literal content rather than on "did `toLowerCase`
 * just apply Final_Sigma?", *any* position after step 1 catches that,
 * including one between steps 1 and 3. The `U+1D6D3` case in the test
 * suite pins the behaviour; nothing pins the position beyond step 3,
 * because nothing needs to.
 *
 * The common case — both strings pure ASCII — fast-paths through
 * plain `.toLowerCase()` so the extra normalisation cost is only
 * paid on non-ASCII input.
 *
 * This matches what `Intl.Collator` with `sensitivity: 'base'` does
 * for whole-string equality, adapted to substring search via
 * `String.prototype.includes`.
 */

const COMBINING_DIACRITICS = /[\u0300-\u036F]/g

/**
 * Return `true` when every code unit in `s` is in the ASCII range
 * (`0x00..0x7f`).  Implemented as an imperative scan rather than
 * a regex so oxlint's `eslint/no-control-regex` lint stays out
 * of the way — the range intentionally includes the full ASCII
 * control set, which is correct for the "pure ASCII input?"
 * question and short-circuits the more expensive NFKD path.
 */
function isAsciiOnly(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x7f) return false
  }
  return true
}

/**
 * Fold a string to a canonical form suitable for case- /
 * diacritic-insensitive substring comparison via
 * [`String.prototype.includes`].
 *
 * - ASCII-only input short-circuits to `.toLowerCase()` (cheap).
 * - Non-ASCII input is NFKD-normalised, stripped of combining
 *   marks, lowercased, has `ß` replaced with `ss`, and has the
 *   word-final Greek sigma `ς` collapsed onto `σ`.
 *
 * Apply this function to **both** sides of the comparison —
 * `foldForSearch(haystack).includes(foldForSearch(needle))`. That is
 * necessary but **not sufficient**, and it is not what makes the
 * comparison sound: folding both sides only lines up when the fold is
 * *context-free*, i.e. each character's image depends on that
 * character alone. `.toLowerCase()` is not context-free — Final_Sigma
 * makes `Σ` fold to `ς` word-finally and `σ` otherwise — so before
 * step 5 of the list at the top of this file,
 * `foldForSearch('ΟΔΟΣ')` was `'οδος'` while
 * `foldForSearch('Σ')` was `'σ'` and the `includes` failed with the
 * both-sides rule scrupulously obeyed. The sigma collapse is
 * what restores context-freedom; the rule is only safe on top of it.
 */
export function foldForSearch(s: string): string {
  // The ASCII fast path needs no sigma collapse: every sigma form is
  // above U+007F, so any string containing one fails `isAsciiOnly` and
  // takes the branch below.
  if (isAsciiOnly(s)) return s.toLowerCase()
  return s
    .normalize('NFKD')
    .replace(COMBINING_DIACRITICS, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ς/g, 'σ')
}

/**
 * Convenience: does `haystack` contain `needle` after Unicode-aware
 * folding on both sides?  Returns `true` when `needle` is empty so
 * callers can use it directly in filter predicates.
 */
export function matchesSearchFolded(haystack: string, needle: string): boolean {
  if (needle === '') return true
  return foldForSearch(haystack).includes(foldForSearch(needle))
}

/**
 * Locate the index of the first folded match of `needle` in
 * `haystack`.  Returns `-1` when no match exists.
 *
 * Thin wrapper around [`findFoldedMatch`] for callers that only need
 * the start offset.  Use `findFoldedMatch` when you also need the
 * length of the matched span in the original string — slicing the
 * original with `needle.length` is incorrect when the fold changes
 * character length (e.g., `ß` → `ss`, `ﬁ` → `fi`).
 */
export function indexOfFolded(haystack: string, needle: string): number {
  const match = findFoldedMatch(haystack, needle)
  return match === null ? -1 : match.start
}

/**
 * Locate the first folded match of `needle` in `haystack`, returning
 * both the start offset AND the length of the original-string slice
 * that produced the folded match.  Returns `null` when no match exists.
 *
 * This is the highlight-correctness counterpart to [`indexOfFolded`].
 * When the fold changes character length, using `needle.length` to
 * slice the original overshoots or undershoots the visual match:
 *
 *  - "Straße" with needle "rasse": folded haystack is "strasse", folded
 *    needle is "rasse" (length 5). The original substring covering the
 *    match is "raße" — only 4 code units, not 5. Highlighting
 *    `slice(start, start + 5)` would extend one character past the
 *    visual match (PAGES-FOLD-MARK).
 *  - "İstanbul" with needle "istanbul": folded "istanbul" is 8 code
 *    units, but `İ` is a single code unit in the original. The original
 *    span is 8 code units (İ + 7 ASCII), so for this case needle-length
 *    happens to coincide with original-span length — but in general
 *    NFKD decomposition can inject code units (combining marks) that
 *    `findFoldedMatch` handles by walking original code units one at
 *    a time and accumulating their folded output.
 *
 * Walks haystack one code **point** at a time, accumulating the fold of
 * each code point onto a running buffer.  Per-code-point folding is
 * safe because the fold is *context-free up to canonical reordering,
 * which is length-preserving* — each code point's image depends on
 * that code point alone: NFKD decomposes individual code points
 * independently, combining-mark stripping never re-introduces context
 * across characters, and `.toLowerCase()`'s one context-sensitive
 * rule, Final_Sigma, is undone by the `ς` → `σ` collapse in
 * [`foldForSearch`].  That last clause is load-bearing: without it, a `Σ`
 * folded in isolation becomes `σ` while the whole-string `haystackFolded`
 * turns a word-final one into `ς`, so the two buffers disagree in
 * *content*.  The span arithmetic would survive that only by luck — both
 * sigma forms are a single UTF-16 code unit, so the two buffers would still
 * agree in *length*, which is
 * all this loop compares.
 *
 * The "up to canonical reordering" residual, stated to the precision it
 * actually has: NFKD also reorders adjacent combining marks by combining
 * class outside the U+0300..U+036F range this file strips (e.g. U+0653,
 * ccc 230, before U+0655, ccc 220, come out swapped by the whole-string
 * fold), and the per-code-point walk below does not perform that
 * reordering.  Reordering is length-preserving, so the two agree on the
 * length of a *completed* mark run — but they disagree on its
 * *contents*, and therefore on which original offset a folded index
 * landing **inside** the run denotes.  "Length is all this loop
 * compares" is what makes the run's two endpoints line up; it is not a
 * guarantee about its interior.
 *
 * That gap is reachable whenever a folded index lands inside a
 * reordered run.  A BMP-only example shows the offset corruption
 * alone, with no plane-mixing involved: for haystack
 * `"A" U+0653 U+0655 "Z"` searched for `U+0653`, the whole-string fold
 * is `"a" U+0655 U+0653 "z"` (ccc 220 before ccc 230), so `foldedIdx`
 * is 2.  The walk answers `{start: 2, length: 1}`, spanning `U+0655`,
 * where the correct span is `{start: 1, length: 1}` — right length,
 * wrong character.  Verified by running this function.
 *
 * Mixing planes additionally corrupts the length, not just the offset.
 * For haystack `"A" U+302A U+1D167 "Z"` searched for `U+1D167`, the
 * whole-string fold is `"a" U+1D167 U+302A "z"` (U+1D167 sorts first),
 * so `foldedIdx` is 1 — one UTF-16 unit in, i.e. *inside* U+1D167's
 * surrogate pair — while the walk first reaches buffer length 1 having
 * consumed only `"A"`.  It answers `{start: 1, length: 3}`, spanning
 * `U+302A U+1D167`, where the correct span is `{start: 2, length: 2}`.
 * Verified by running this function, not reasoned about.
 *
 * Pre-existing, and left unfixed rather than fenced off with a
 * narrower claim than it can support.  The BMP case needs nothing more
 * exotic than two ordinary Arabic combining diacritics with reversed
 * combining classes — it is not confined to the esoteric input the
 * mixed-plane case needs.  A future context-sensitive rule that was NOT
 * length-preserving would corrupt spans outright, at the endpoints too,
 * so keep new folds context-free rather than relying on either
 * coincidence.
 *
 * Walking code *units* instead would split surrogate pairs: a
 * supplementary-plane compatibility character such as 𝐀 (U+1D400)
 * NFKD-folds to "a" as a whole code point, but its two lone surrogate
 * halves fold to themselves — desyncing the running buffer from the
 * whole-string fold and corrupting the span math.  O(n) on the
 * haystack length.
 */
export function findFoldedMatch(
  haystack: string,
  needle: string,
): { start: number; length: number } | null {
  if (needle === '') return { start: 0, length: 0 }
  if (isAsciiOnly(haystack) && isAsciiOnly(needle)) {
    // Fast path: ASCII folds 1:1, so original-span length == needle.length.
    const idx = haystack.toLowerCase().indexOf(needle.toLowerCase())
    return idx === -1 ? null : { start: idx, length: needle.length }
  }
  const foldedNeedle = foldForSearch(needle)
  const haystackFolded = foldForSearch(haystack)
  const foldedIdx = haystackFolded.indexOf(foldedNeedle)
  if (foldedIdx === -1) return null
  const foldedEnd = foldedIdx + foldedNeedle.length
  let originalCursor = 0
  let prevCursor = 0
  let foldedSoFar = ''
  let start: number | null = null
  while (true) {
    if (start === null && foldedSoFar.length >= foldedIdx) {
      // A fold that overshot `foldedIdx` (ß → ss with the match
      // starting on the second s) came from the previous code point, which
      // supplied the matched prefix and belongs inside the span.
      start = foldedSoFar.length > foldedIdx ? prevCursor : originalCursor
    }
    if (start !== null && foldedSoFar.length >= foldedEnd) {
      // Greedily absorb trailing code points that fold to nothing (e.g.
      // standalone combining marks) — they visually attach to the last
      // matched base character so they belong inside the highlight span.
      if (originalCursor < haystack.length) {
        const next = String.fromCodePoint(haystack.codePointAt(originalCursor) as number)
        if (foldForSearch(next) === '') {
          originalCursor += next.length
          continue
        }
      }
      return { start, length: originalCursor - start }
    }
    if (originalCursor >= haystack.length) break
    // Step by full code point — `charAt` would split surrogate pairs and
    // fold each lone half to itself, desyncing from the whole-string fold.
    const ch = String.fromCodePoint(haystack.codePointAt(originalCursor) as number)
    foldedSoFar += foldForSearch(ch)
    prevCursor = originalCursor
    originalCursor += ch.length
  }
  // Defensive fallback: should not happen for well-formed input.
  return null
}

/** Whether `haystack` holds every word of `typed`, in any order. */
export function matchesWordsFolded(haystack: string, typed: string): boolean {
  const text = foldForSearch(haystack)
  return foldForSearch(typed)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

/** Where `typed` stands in `text`, or each of its words where they do not stand together. */
export function findFoldedWords(text: string, typed: string): { start: number; length: number }[] {
  const whole = findFoldedMatch(text, typed)
  const found = whole
    ? [whole]
    : typed.split(/\s+/).flatMap((word) => findFoldedMatch(text, word) ?? [])
  // Of two that start together the longer one, and none that starts in another.
  let end = 0
  return found
    .toSorted((a, b) => a.start - b.start || b.length - a.length)
    .filter(({ start, length }) => {
      if (start < end || length === 0) return false
      end = start + length
      return true
    })
}
