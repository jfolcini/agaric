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

/**
 * `take_edit_back`: what the other device changed before the text taken back
 * and after it both stay, and what `nowText` and the text put back share where
 * they touch is written once. `null` when `nowText` no longer holds that text.
 */
export function takeEditBack(wroteText: string, foundText: string, nowText: string): string | null {
  const wrote = Array.from(wroteText)
  const now = Array.from(nowText)
  const [start, end, putBack] = splice(wrote, Array.from(foundText))
  const [theirStart, theirEnd] = splice(wrote, now)
  const endsHere = theirEnd === start
  const startsHere = end === theirStart
  const holdsIt = !endsHere && !startsHere
  const apart = holdsIt ? rebaseEdit(wroteText, foundText, nowText) : null
  if (apart !== null) return apart
  const around: Around = [wrote.slice(0, start), wrote.slice(start, end), wrote.slice(end)]
  const first = Math.min(theirStart, start)
  const last = now.length - Math.min(wrote.length - theirEnd, wrote.length - end) - (end - start)
  let best: PutBack | null = null
  for (let at = first; at <= last; at++) {
    if (!holdsIt && !(endsHere && at === last) && !(startsHere && at === first)) continue
    const here = putBackAt(around, putBack.join(''), now, at)
    if (here === null) continue
    // Where they left the most of the text around it, then the shortest text;
    // of two as good, theirs first.
    const shorter = byteLength(here.text) <= byteLength(best?.text ?? here.text)
    if (best === null || here.left > best.left || (here.left === best.left && shorter)) best = here
  }
  return best?.text ?? null
}

/** The text before the text taken back, that text, and the text after it. */
type Around = [string[], string[], string[]]
interface PutBack {
  left: number
  text: string
}

/** `put_back_at`: `now` with `putBack` where it holds `taken` at `at`, if it does. */
function putBackAt(
  [before, taken, after]: Around,
  putBack: string,
  now: string[],
  at: number,
): PutBack | null {
  if (taken.some((char, i) => now[at + i] !== char)) return null
  const nowBefore = now.slice(0, at)
  const nowAfter = now.slice(at + taken.length)
  const [beforeStart, beforeEnd, theirsBefore] = splice(before, nowBefore)
  const [afterStart, afterEnd, theirsAfter] = splice(after, nowAfter)
  const endsHere = beforeEnd === before.length ? theirsBefore : []
  const startsHere = afterStart === 0 ? theirsAfter : []
  // One text of theirs is not cut in two.
  if (taken.length === 0 && endsHere.length > 0 && startsHere.length > 0) return null
  const [ends, starts] = [endsHere.join(''), startsHere.join('')]
  let text = putBack.includes(ends) ? putBack : joined(ends, putBack)
  if (!putBack.includes(starts)) text = joined(text, starts)
  const gone = [...before.slice(beforeStart, beforeEnd), ...after.slice(afterStart, afterEnd)]
  return {
    left: byteLength([...before, ...after].join('')) - byteLength(gone.join('')),
    text: [
      ...nowBefore.slice(0, nowBefore.length - endsHere.length),
      text,
      ...nowAfter.slice(startsHere.length),
    ].join(''),
  }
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
