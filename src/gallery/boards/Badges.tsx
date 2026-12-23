import { Tag } from 'lucide-react'
import type { ReactElement } from 'react'

import { DateChip } from '@/components/common/DateChip'
import { PriorityBadge } from '@/components/editor/PriorityBadge'
import { PropertyChip } from '@/components/properties/PropertyChip'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Badge } from '@/components/ui/badge'
import { FilterPill } from '@/components/ui/filter-pill'
import { Kbd } from '@/components/ui/kbd'
import { metaChipVariants } from '@/components/ui/meta-chip'
import { SectionCount } from '@/components/ui/section-count'
import { Row } from '@/gallery/Row'

const TONES = ['default', 'secondary', 'destructive', 'outline', 'tag', 'property'] as const
/** The tour's clock is fixed on 25 November 2026. */
const DUE = { overdue: '2026-11-20', today: '2026-11-25', later: '2026-12-09' }
const PAGE = '01JDR3N0000000000000000001'
const GONE = '01JDR3N0000000000000000002'

export function Badges(): ReactElement {
  const references = renderRichContent(
    `A page [[${PAGE}]], a block ((${PAGE})), a tag #[${PAGE}], a [link](https://example.com), and one that is gone [[${GONE}]].`,
    {
      interactive: true,
      resolveBlockTitle: (id) => (id === PAGE ? 'Reading list' : undefined),
      resolveTagName: () => 'work',
      resolveBlockStatus: (id) => (id === PAGE ? 'active' : 'deleted'),
      resolveTagStatus: () => 'active',
    },
  )
  return (
    <>
      <Row label="badge">
        {TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
        <Badge tone="secondary">
          <Tag /> icon
        </Badge>
        <span className="text-sm">
          <SectionCount label="Due" count={12} />
        </span>
      </Row>
      <Row label="priority">
        {['1', '2', '3'].map((level) => (
          <Badge key={level} tone="priority" priorityLevel={level}>
            P{level}
          </Badge>
        ))}
      </Row>
      <Row label="dates">
        {Object.entries(DUE).map(([name, date]) => (
          <DateChip key={name} kind="due" date={date} />
        ))}
        <DateChip kind="scheduled" date={DUE.later} />
        <DateChip kind="due" date={DUE.later} onClick={() => undefined} data-force="hover" />
      </Row>
      <Row label="a task's chips, its row hovered">
        <span className="flex items-center gap-2 rounded-md bg-accent/50 p-2">
          {['1', '2', '3'].map((level) => (
            <PriorityBadge key={level} priority={level} />
          ))}
          <DateChip kind="due" date={DUE.later} />
          <span className={metaChipVariants({ tone: 'neutral' })}>Weekly</span>
          <span className={metaChipVariants({ tone: 'outline' })}>+3</span>
        </span>
      </Row>
      <Row label="properties">
        <PropertyChip propKey="effort" value="1d" />
        <PropertyChip propKey="assignee" value="Robin" onClick={() => undefined} />
        <PropertyChip propKey="url" value="https://example.com/spec" />
        <PropertyChip propKey="size" value="huge" unfit />
      </Row>
      <Row label="filters">
        <FilterPill label="Tag: work" onRemove={() => undefined} removeAriaLabel="Remove" />
        <FilterPill
          label="Text that is far too long to be shown whole in a pill"
          onRemove={() => undefined}
          removeAriaLabel="Remove"
        />
        <FilterPill
          label="Status: TODO"
          onClick={() => undefined}
          onRemove={() => undefined}
          removeAriaLabel="Remove"
          data-force="hover"
        />
        <FilterPill tone="tag" label="work" onRemove={() => undefined} removeAriaLabel="Remove" />
        <FilterPill
          tone="property"
          label="Weekly notes"
          onRemove={() => undefined}
          removeAriaLabel="Remove"
        />
      </Row>
      <Row label="keys">
        <Kbd keys="Ctrl+Shift+P" />
      </Row>
      <Row label="references">
        <p className="text-sm">{references}</p>
      </Row>
    </>
  )
}
