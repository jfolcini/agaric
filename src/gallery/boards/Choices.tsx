import type { ReactElement } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupCard, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Row } from '@/gallery/Row'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

const CHECKS = [false, true, 'indeterminate'] as const

const SAMPLE = <span className="block w-28 rounded-md border bg-background p-3">Aa</span>

export function Choices(): ReactElement {
  return (
    <>
      <Row label="checkbox">
        {CHECKS.map((checked) => (
          <Checkbox key={String(checked)} aria-label={String(checked)} checked={checked} />
        ))}
        <Checkbox aria-label="Focus" checked={false} data-force="focus focus-visible" />
        <Checkbox aria-label="Disabled" checked={false} disabled />
        <Checkbox aria-label="Disabled, on" checked disabled />
      </Row>
      <Row label="switch">
        <Switch aria-label="Off" checked={false} />
        <Switch aria-label="On" checked />
        <Switch aria-label="Focus" checked data-force="focus focus-visible" />
        <Switch aria-label="Disabled" checked={false} disabled />
        <Switch aria-label="Disabled, on" checked disabled />
      </Row>
      <Row label="toggle group">
        <ToggleGroup type="single" value="blocks" aria-label="Editing mode">
          <ToggleGroupItem value="blocks">Blocks</ToggleGroupItem>
          <ToggleGroupItem value="page">Page</ToggleGroupItem>
          <ToggleGroupItem value="hover" data-force="hover">
            Hover
          </ToggleGroupItem>
          <ToggleGroupItem value="disabled" disabled>
            Disabled
          </ToggleGroupItem>
        </ToggleGroup>
      </Row>
      <Row label="toggle group, cards">
        <ToggleGroup type="single" variant="cards" value="inter" aria-label="Typeface">
          <ToggleGroupCard value="inter" label="Inter">
            {SAMPLE}
          </ToggleGroupCard>
          <ToggleGroupCard value="hover" label="Hover" data-force="hover">
            {SAMPLE}
          </ToggleGroupCard>
          <ToggleGroupCard value="focus" label="Focus" data-force="focus focus-visible">
            {SAMPLE}
          </ToggleGroupCard>
          <ToggleGroupCard value="described" label="Described" description="With a line below.">
            {SAMPLE}
          </ToggleGroupCard>
          <ToggleGroupCard value="disabled" label="Disabled" disabled>
            {SAMPLE}
          </ToggleGroupCard>
        </ToggleGroup>
      </Row>
      <Row label="tabs">
        <Tabs value="day">
          <TabsList aria-label="Journal">
            <TabsTrigger value="day">Day</TabsTrigger>
            <TabsTrigger value="week">Week</TabsTrigger>
            <TabsTrigger value="hover" data-force="hover">
              Hover
            </TabsTrigger>
            <TabsTrigger value="focus" data-force="focus focus-visible">
              Focus
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </Row>
      <Row label="slider">
        <Slider aria-label="Zoom" defaultValue={[40]} className="w-56" />
        <Slider aria-label="Zoom, disabled" defaultValue={[40]} className="w-56" disabled />
      </Row>
      <Row label="colour">
        <ColorSwatchPicker
          aria-label="Tag colour"
          swatches={TAG_COLOR_PRESETS.map(({ name, value }) => ({
            value,
            label: name,
            color: `var(--${value})`,
          }))}
          value="accent-violet"
          onValueChange={() => undefined}
          onClear={() => undefined}
          clearLabel="No colour"
        />
      </Row>
      <Row label="colour, or in words">
        <ColorSwatchPicker
          aria-label="Accent"
          namedChoices={[
            { value: 'default', label: 'Theme default' },
            { value: 'space', label: 'Each space’s own' },
          ]}
          swatches={TAG_COLOR_PRESETS.map(({ name, value }) => ({
            value,
            label: name,
            color: `var(--${value})`,
          }))}
          value="default"
          onValueChange={() => undefined}
        />
      </Row>
    </>
  )
}
