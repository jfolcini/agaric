/**
 * Mirror of `agaric_engine::edit_rebase`: an editor that started from
 * `baseText` has its change replayed on the text the block holds now, unless
 * the two changes share text. Counted in code points, as Rust counts chars.
 */

/** The one splice turning `old` into `next`: `[start, end)` of `old`, and its replacement. */
function splice(old: string[], next: string[]): [number, number, string[]] {
  let prefix = 0
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++
  let suffix = 0
  while (
    suffix < old.length - prefix &&
    suffix < next.length - prefix &&
    old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix++
  }
  return [prefix, old.length - suffix, next.slice(prefix, next.length - suffix)]
}

/** `rebase_edit`: `null` when the two changes overlap. */
export function rebaseEdit(baseText: string, toText: string, currentText: string): string | null {
  if (toText === currentText) return toText
  const base = Array.from(baseText)
  const current = Array.from(currentText)
  const [start, end, typed] = splice(base, Array.from(toText))
  const [theirStart, theirEnd, theirs] = splice(base, current)
  let shift: number
  if (theirEnd <= start) shift = theirStart + theirs.length - theirEnd
  else if (end <= theirStart) shift = 0
  else return null
  return [...current.slice(0, start + shift), ...typed, ...current.slice(end + shift)].join('')
}

/** `take_edit_back`: what `nowText` and the text put back share where they touch is written once. */
export function takeEditBack(wroteText: string, foundText: string, nowText: string): string | null {
  const wrote = Array.from(wroteText)
  const now = Array.from(nowText)
  const [start, end, putBackChars] = splice(wrote, Array.from(foundText))
  const [theirStart, theirEnd, theirChars] = splice(wrote, now)
  const before = theirEnd === start
  const after = end === theirStart
  if (!before && !after) return rebaseEdit(wroteText, foundText, nowText)
  const [putBack, theirs] = [putBackChars.join(''), theirChars.join('')]
  const first = joined(theirs, putBack)
  const second = joined(putBack, theirs)
  let [at, text] = [Math.min(theirStart, start), putBack]
  if (!putBack.includes(theirs))
    [at, text] =
      before && (!after || byteLength(first) <= byteLength(second))
        ? [theirStart, first]
        : [start, second]
  const rest = at + theirChars.length + (end - start)
  return [...now.slice(0, at), text, ...now.slice(rest)].join('')
}

/** The backend's `len`: UTF-8 bytes. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** `before` and `after` in a row, the longest text one ends and the other starts with once. */
function joined(before: string, after: string): string {
  let shared = after.length
  while (!before.endsWith(after.slice(0, shared))) shared--
  return before + after.slice(shared)
}

/** `rebased_onto` in `commands/blocks/crud.rs`. */
export function rebasedOnto(
  current: string,
  baseText: string | null | undefined,
  toText: string,
): string {
  if (baseText == null) return toText
  return rebaseEdit(baseText, toText, current) ?? toText
}
