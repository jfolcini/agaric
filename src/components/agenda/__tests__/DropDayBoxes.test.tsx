/** Tests for DropDayBoxes: where a virtual list's days are, though not all their rows are drawn. */

import type { VirtualItem } from '@tanstack/react-virtual'
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { DropDayBoxes } from '@/components/agenda/DropDayBoxes'

it('draws one box a day over its heading and rows, and none where a group is no day', async () => {
  // Overdue, then a day whose rows are in two page groups, then another day.
  const groups = [null, '2099-01-02', undefined, '2099-01-03'] as const
  const rows = groups.flatMap((day, i) => [
    { kind: 'group-header' as const, key: `h${i}`, group: day },
    { kind: 'item' as const, key: `r${i}`, item: {}, flatItemIndex: i },
  ])
  const measurements = rows.map(
    (_, i) => ({ start: 100 + i * 10, end: 110 + i * 10 }) as VirtualItem,
  )
  const { container } = render(
    <ul>
      <DropDayBoxes rows={rows} measurements={measurements} dayOf={(day) => day} offset={100} />
      <li>Row</li>
    </ul>,
  )
  const boxes = [...container.querySelectorAll<HTMLElement>('[data-drop-date]')]
  expect(boxes.map((b) => [b.dataset['dropDate'], b.style.top, b.style.height])).toEqual([
    ['2099-01-02', '20px', '40px'],
    ['2099-01-03', '60px', '20px'],
  ])
  expect(container.querySelectorAll('[aria-hidden]')).toHaveLength(2)
  expect(await axe(container)).toHaveNoViolations()
})
