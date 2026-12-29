import { getAppLocaleTag } from '@/lib/date-locale'

/**
 * Format a timestamp for display as an absolute date/time.
 *
 * For relative ("2 hours ago") strings use `formatRelativeTime` from
 * `format-relative-time.ts` — it is i18n-aware. This function only
 * produces absolute, locale-formatted output.
 *
 * This used to pass `undefined` as the `toLocaleDateString` locale,
 * which resolves the OS/browser locale. That disagreed with `date-fns`
 * call sites (always `en-US`) AND, independent of that mismatch, could
 * disagree with the i18next UI catalog itself: a non-English-OS user would
 * see an English UI (the catalog is pinned to `'en'`) next to
 * OS-language dates — the same "two languages in one view" defect,
 * relocated rather than fixed. Passing `getAppLocaleTag()`
 * (`src/lib/date-locale.ts` — `i18n.language` itself) instead of
 * `undefined` binds this to the SAME source the UI text and every
 * `date-fns` call resolve from, so none of the three can ever disagree.
 *
 * @param value - either an ISO 8601 string or epoch-milliseconds number
 *   (some columns are ISO TEXT, others INTEGER ms; `new Date(value)` accepts both)
 * @param style - 'full' (date + time) or 'date' (date only)
 */
export function formatTimestamp(value: string | number, style: 'full' | 'date' = 'full'): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const locale = getAppLocaleTag()

  if (style === 'date') {
    return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })
  }

  return date.toLocaleDateString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Truncate a string (typically a block/device ID) for display. */
export function truncateId(id: string, len = 12): string {
  if (id.length <= len) return id
  return `${id.slice(0, len)}...`
}

const SIZE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const

/**
 * Format a byte count for human display. Uses 1024-based units
 * because file sizes coming from `File.size` are byte counts of file
 * content, and the import progress UI is comparing against on-disk
 * markdown that file managers also display in KB/MB.
 *
 *   formatBytes(0)         -> "0 B"
 *   formatBytes(512)       -> "512 B"
 *   formatBytes(2048)      -> "2.0 KB"
 *   formatBytes(5_242_880) -> "5.0 MB"
 *
 * The number and the unit are the app language's ("5,0 MB", "5,0 Mo"), or `locale`'s.
 */
export function formatBytes(bytes: number, locale = getAppLocaleTag()): string {
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  const i = Math.min(
    SIZE_UNITS.length - 1,
    Math.floor(Math.log(Math.max(size, 1)) / Math.log(1024)),
  )
  const digits = i === 0 ? 0 : 1
  const parts = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: SIZE_UNITS[i],
    unitDisplay: 'narrow',
    useGrouping: false,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).formatToParts(size / 1024 ** i)
  const unit = parts.find((part) => part.type === 'unit')?.value ?? ''
  const number = parts.filter((part) => part.type !== 'unit' && part.type !== 'literal')
  // CLDR writes the 1000-based "kB"; a file manager writes "KB".
  return `${number.map((part) => part.value).join('')} ${unit.replace('k', 'K')}`
}

/** Crockford base32 alphabet used by ULIDs. */
export const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * Decode a ULID to a Date by extracting the 48-bit millisecond timestamp
 * encoded in the first 10 Crockford base32 characters.
 * Returns null if the ULID is malformed or the timestamp is invalid.
 */
export function ulidToDate(ulid: string): Date | null {
  if (!ulid || ulid.length < 10) return null
  try {
    const timeChars = ulid.slice(0, 10).toUpperCase()
    let timestamp = 0
    for (const ch of timeChars) {
      const val = CROCKFORD_BASE32.indexOf(ch)
      if (val === -1) return null
      timestamp = timestamp * 32 + val
    }
    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime()) || date.getTime() < 0) return null
    return date
  } catch {
    return null
  }
}
