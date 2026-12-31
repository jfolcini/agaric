/**
 * SQLite collation primitives, modelled once.
 *
 * Two orderings show up wherever this app re-establishes a backend `ORDER BY`
 * on the frontend (the picker name caches, the Tauri mock's comparators), and
 * JS's defaults are wrong for BOTH of them:
 *
 *  - `String.prototype.toLowerCase()` folds every cased Unicode character;
 *    SQLite's `NOCASE` folds ONLY ASCII `A`-`Z`. See {@link foldAsciiUppercase}.
 *  - JS `<` / `localeCompare` on strings compare UTF-16 code units (or an ICU
 *    locale collation); SQLite's default `BINARY` collation memcmps UTF-8
 *    BYTES. See {@link compareUtf8Bytes}.
 *
 * The filters compare by the app's own fold, which does fold every letter:
 * {@link foldCase}.
 *
 * Shared by `use-block-resolve.ts`'s picker caches and the Tauri mock's
 * `compareMetaRows`, so both match the same backend clause through the same
 * code rather than through a second spelling of it that could drift.
 */

/**
 * SQLite's `NOCASE` collation folds ONLY ASCII `A`-`Z`, unlike
 * `String.toLowerCase()` which folds every cased Unicode character. Mirrors
 * that exactly, so a `COLLATE NOCASE` comparison is matched rather than
 * approximated.
 */
export function foldAsciiUppercase(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase())
}

/**
 * `fold` (`agaric-core/src/text_case.rs`), which the `IGNORE_CASE` collation
 * compares by: every letter without its case, one at a time, so a sigma folds
 * the same wherever it stands. An ASCII letter equals ASCII letters only, and
 * a letter with a longer lower case (`İ`) stays as it is.
 */
export function foldCase(s: string): string {
  return Array.from(s, (c) => {
    if (/[A-Z]/.test(c)) return c.toLowerCase()
    const lower = c.toLowerCase()
    if (lower === 'ς') return 'σ'
    return lower.length > c.length || lower < '\u0080' ? c : lower
  }).join('')
}

let cases: Map<string, string> | undefined

/** `CASES` (`agaric-core/src/text_case.rs`): every letter outside ASCII that has another case, under its {@link foldCase}. */
function readCases(): Map<string, string> {
  const read = new Map<string, string>()
  for (let code = 0x80; code <= 0x1ffff; code++) {
    const c = String.fromCodePoint(code)
    const folded = foldCase(c)
    if (folded !== c) read.set(folded, (read.get(folded) ?? folded) + c)
  }
  return read
}

/** `spellings` (`agaric-core/src/text_case.rs`): `c`, a letter outside ASCII, in each case {@link foldCase} holds equal. */
export function spellings(c: string): string {
  // Its cases are ASCII, which a caller folds; and the table takes long enough to build to be seen.
  if (c < '\u0080') return c
  cases ??= readCases()
  return cases.get(foldCase(c)) ?? c
}

// JS `<` on strings compares UTF-16 CODE UNITS; SQLite's default
// BINARY collation compares UTF-8 BYTES. The two agree everywhere EXCEPT when
// a supplementary-plane character (U+10000+, encoded in UTF-16 as a surrogate
// pair whose leading unit is 0xD800-0xDBFF) is compared against a BMP
// character whose code point falls in 0xE000-0xFFFF: UTF-16 code-unit order
// puts the supplementary character first (0xD800-0xDBFF < 0xE000-0xFFFF),
// while UTF-8 byte order puts it last (its 4-byte encoding starts with
// 0xF0-0xF4, which is greater than the 3-byte encoding's 0xE0-0xEF lead byte
// for that BMP range). UTF-8 byte order is code-point order, so comparing code
// points sidesteps the surrogate-pair encoding and matches BINARY exactly.
//
// `localeCompare` is further off still: it is an ICU collation, so it can
// disagree with byte order on ASCII too (case and digit/letter weighting) and
// on every accented or non-Latin character.

/** A lone surrogate is encoded as U+FFFD, as `TextEncoder` and Rust's lossy UTF-8 do. */
function utf8CodePoint(s: string, i: number): number {
  const c = s.codePointAt(i) as number
  return c >= 0xd800 && c <= 0xdfff ? 0xfffd : c
}

/**
 * Compare two strings as SQLite's `BINARY` collation does — by UTF-8 bytes,
 * walked as code points so the comparators that call it per pair allocate
 * nothing.
 */
export function compareUtf8Bytes(a: string, b: string): number {
  // Equal code points take equal UTF-16 widths, so one index walks both.
  let i = 0
  while (i < a.length && i < b.length) {
    const ca = utf8CodePoint(a, i)
    const cb = utf8CodePoint(b, i)
    if (ca !== cb) return ca < cb ? -1 : 1
    i += ca > 0xffff ? 2 : 1
  }
  return a.length - b.length
}

/** `COLLATE NOCASE` — {@link foldAsciiUppercase} then a `BINARY` memcmp. */
export function compareNocase(a: string, b: string): number {
  return compareUtf8Bytes(foldAsciiUppercase(a), foldAsciiUppercase(b))
}
