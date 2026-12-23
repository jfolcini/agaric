import { Bookmark } from 'lucide-react'
import type { ReactElement } from 'react'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { IconButton } from '@/components/ui/icon-button'
import { MetricCard } from '@/components/ui/metric-card'
import { SectionGroupHeader } from '@/components/ui/section-group-header'
import { SectionHeading } from '@/components/ui/section-heading'
import { SettingRow } from '@/components/ui/setting-row'
import { ToggleRow } from '@/components/ui/toggle-row'

export function Headings(): ReactElement {
  return (
    <div className="flex max-w-full flex-col gap-6" style={{ width: '42rem' }}>
      <FeaturePageHeader
        title="Page title"
        actions={
          <>
            <Button size="sm" variant="outline">
              Saved views
            </Button>
            <Button size="sm">New page</Button>
          </>
        }
        kebab={
          <IconButton tooltip="Bookmark" ariaLabel="Bookmark" variant="ghost" size="icon-sm">
            <Bookmark />
          </IconButton>
        }
      />
      <SectionHeading level={2} size="section">
        Part of a dialog
      </SectionHeading>
      <SectionHeading
        level={2}
        size="sub"
        count={2}
        action={
          <Button size="sm" variant="outline">
            Sync all
          </Button>
        }
      >
        Paired devices
      </SectionHeading>
      <SectionGroupHeader>Section</SectionGroupHeader>
      <CollapsiblePanelHeader isCollapsed={false} onToggle={() => undefined}>
        Open panel
      </CollapsiblePanelHeader>
      <CollapsiblePanelHeader isCollapsed onToggle={() => undefined}>
        Closed panel
      </CollapsiblePanelHeader>
      <Card>
        <CardHeader>
          <CardTitle>A card of settings</CardTitle>
          <CardDescription>What the settings in it are about.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <SettingRow label="Week starts on" description="In the calendar and the week view.">
            <Button size="sm" variant="outline">
              Change
            </Button>
          </SettingRow>
          <ToggleRow
            id="gallery-on"
            label="Remind me of due tasks"
            description="Once a day, on this device."
            checked
            onCheckedChange={() => undefined}
          />
          <ToggleRow
            id="gallery-off"
            label="A setting that cannot be changed"
            checked={false}
            disabled
            onCheckedChange={() => undefined}
          />
        </CardContent>
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <MetricCard label="Blocks" value="1,024" />
        <MetricCard label="Pages" value="312" />
      </div>
    </div>
  )
}
