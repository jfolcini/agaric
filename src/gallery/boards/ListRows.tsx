import type { ReactElement } from 'react'

import { DateChip } from '@/components/common/DateChip'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { PageTreeItem } from '@/components/pages/PageTreeItem'
import { Badge } from '@/components/ui/badge'
import { CardButton } from '@/components/ui/card-button'
import { Checkbox } from '@/components/ui/checkbox'
import { ListItem, listCardVariants, listHeaderVariants } from '@/components/ui/list-item'
import { SectionCount } from '@/components/ui/section-count'
import type { PageTreeNode } from '@/lib/page-tree'

const ROWS = { idle: undefined, hover: 'hover', focus: 'focus focus-visible' }

const TREE: PageTreeNode = {
  name: 'Health',
  fullPath: 'Health',
  children: [
    { name: 'Running log', fullPath: 'Health/Running log', pageId: 'running', children: [] },
    { name: 'Meal plan', fullPath: 'Health/Meal plan', pageId: 'meals', children: [] },
  ],
}

export function ListRows(): ReactElement {
  return (
    <div className="flex max-w-full flex-col gap-6" style={{ width: '42rem' }}>
      <div className={listCardVariants()}>
        <div className={listHeaderVariants()}>
          <SectionCount label="Pages" count={4} />
        </div>
        <ul>
          {Object.entries(ROWS).map(([name, force]) => (
            <ListItem key={name} data-force={force}>
              <span className="flex-1 text-sm">Page, {name}</span>
              <span className="text-xs text-muted-foreground">3d</span>
            </ListItem>
          ))}
          <ListItem>
            <span className="flex-1 text-sm">Page, checked</span>
            <Checkbox aria-label="Select" checked />
          </ListItem>
        </ul>
      </div>
      <div className={listCardVariants()}>
        <div className={listHeaderVariants()}>
          <SectionCount label="Overdue" count={2} />
        </div>
        <ul>
          <ListItem density="compact">
            <TaskMarkerButton blockId="" todoState="TODO" />
            <span className="flex-1 text-sm">A task, compact</span>
            <Badge tone="priority" size="sm" priorityLevel="1">
              P1
            </Badge>
            <DateChip kind="due" date="2026-11-20" />
          </ListItem>
          <ListItem density="compact" data-force="hover">
            <TaskMarkerButton blockId="" todoState="DOING" />
            <span className="flex-1 text-sm">A task, hover</span>
          </ListItem>
        </ul>
      </div>
      <CardButton>A result</CardButton>
      <CardButton data-force="hover">A result, hover</CardButton>
      <PageTreeItem
        node={TREE}
        depth={0}
        onNavigate={() => undefined}
        onCreateUnder={() => undefined}
        filterText=""
        forceExpand
      />
    </div>
  )
}
