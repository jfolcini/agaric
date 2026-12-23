/**
 * SectionCount — how a section header or a tab writes its count: the label,
 * then, 8 px after it, the number in the muted count tone at the header's own type size:
 * "Completed 2". Several pairs on one header join with a middle dot,
 * "Due 1 · Scheduled 2". A count known only as a bound comes as its text ("50+").
 */

import type * as React from 'react'

import { Badge } from '@/components/ui/badge'

interface SectionCountProps {
  label: React.ReactNode
  count: number | string
}

function SectionCount({ label, count }: SectionCountProps): React.ReactElement {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-2">
      {/* The space is for a screen reader: between flex items it takes no room. */}
      <span className="min-w-0">{label}</span>{' '}
      <Badge tone="metadata" className="border-0 text-[length:inherit]">
        {count}
      </Badge>
    </span>
  )
}

export { SectionCount }
