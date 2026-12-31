/** Hours, minutes after a separator or none, and `h`, `Uhr` or an English half of the day. */
const TIME_TEXT = /^(\d{1,2})(?:\s*(?:[:.,h]|uhr)?\s*(\d{2}))?\s*(?:h|uhr|([ap])\.?\s?(?:m\.?)?)?$/

/**
 * The `HH:MM` a person means by `text`: 830, 0830, 8:30, 17.45, 17h45, 17h,
 * 9:15p, 9 PM, 9 Uhr 30. `null` for anything else.
 */
export function parseTimeText(text: string): string | null {
  const [, hourText, minuteText = '00', half] = TIME_TEXT.exec(text.trim().toLowerCase()) ?? []
  if (hourText === undefined) return null
  let hour = Number(hourText)
  if (half !== undefined) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (half === 'p' ? 12 : 0)
  }
  if (hour > 23 || Number(minuteText) > 59) return null
  return `${String(hour).padStart(2, '0')}:${minuteText}`
}
