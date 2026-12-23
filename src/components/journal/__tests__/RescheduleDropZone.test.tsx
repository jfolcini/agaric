/** Tests for RescheduleDropZone: it marks what is in it as a day. A drop on it: `RescheduleDragSourceProvider.test.tsx`. */

import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { dropDayOf } from '@/hooks/useDropDay'

it('is the day of everything in it', async () => {
  const { container } = render(
    <RescheduleDropZone dateStr="2025-01-15">
      <p>Wednesday</p>
    </RescheduleDropZone>,
  )
  const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
  expect(dropDayOf(screen.getByText('Wednesday'))).toBe(zone)
  expect(zone).toHaveAttribute('data-drop-date', '2025-01-15')
  expect(await axe(container)).toHaveNoViolations()
})
