import type { ReactElement } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

const SURFACES = {
  Page: 'bg-background',
  Card: 'bg-card shadow-(--shadow-resting)',
  Popover: 'bg-popover shadow-(--shadow-floating)',
  Dialog: 'bg-popover shadow-(--shadow-overlay)',
  Sidebar: 'bg-sidebar',
  Muted: 'bg-muted',
}

/** The same controls on every surface they sit on: an edge or a fill that sinks into one shows. */
export function Surfaces(): ReactElement {
  return (
    <div
      className="grid max-w-full gap-4"
      style={{
        width: '64rem',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(18rem, 100%), 1fr))',
      }}
    >
      {Object.entries(SURFACES).map(([name, surface]) => (
        <div key={name} className={`flex flex-col gap-3 rounded-lg border p-4 ${surface}`}>
          <p className="text-sm font-medium">{name}</p>
          <p className="text-sm text-muted-foreground">Text that says less.</p>
          <Input aria-label={name} placeholder="Field" />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm">Save</Button>
            <Button size="sm" variant="outline">
              Outline
            </Button>
            <Button size="sm" variant="secondary">
              Second
            </Button>
            <Button size="sm" variant="ghost" data-force="hover">
              Hover
            </Button>
          </div>
          <div className="flex items-center gap-3">
            <Checkbox aria-label="Off" checked={false} />
            <Checkbox aria-label="On" checked />
            <Switch aria-label="Off" checked={false} />
            <Switch aria-label="On" checked />
          </div>
        </div>
      ))}
    </div>
  )
}
