import { describe, expect, it } from 'vitest'

import { getSourceColor, getSourceLabel } from '@/lib/date-property-colors'
import { t } from '@/lib/i18n'

describe('getSourceColor', () => {
  it('returns date-due token for column:due_date', () => {
    const color = getSourceColor('column:due_date')
    expect(color.light).toContain('date-due')
  })

  it('returns date-scheduled token for column:scheduled_date', () => {
    const color = getSourceColor('column:scheduled_date')
    expect(color.light).toContain('date-scheduled')
  })

  it('returns date-property token for property:* sources', () => {
    const color = getSourceColor('property:deadline')
    expect(color.light).toContain('date-property')
  })

  it('returns muted token for unknown sources', () => {
    const color = getSourceColor('something:unknown')
    expect(color.light).toContain('muted')
  })
})

describe('getSourceLabel', () => {
  it.each([
    ['property:deadline', 'Deadline'],
    ['property:sign_off_day', 'Sign off day'],
    ['property:meeting_date', t('journal.countMeetingDate')],
    ['tag:01KKEC9AJHMOCK000000000001', t('journal.countDateTag')],
  ])('names %s "%s"', (source, label) => {
    expect(getSourceLabel(source, t)).toBe(label)
  })
})
