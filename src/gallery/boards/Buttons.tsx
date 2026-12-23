import { Bold, Italic, Plus, Settings, Trash2 } from 'lucide-react'
import type { ReactElement } from 'react'

import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Row } from '@/gallery/Row'

const VARIANTS = ['default', 'destructive', 'outline', 'secondary', 'ghost', 'link'] as const

export function Buttons(): ReactElement {
  return (
    <>
      {VARIANTS.map((variant) => (
        <Row key={variant} label={variant}>
          <Button variant={variant}>Save</Button>
          <Button variant={variant} data-force="hover">
            Hover
          </Button>
          <Button variant={variant} data-force="hover active">
            Pressed
          </Button>
          <Button variant={variant} data-force="focus focus-visible">
            Focus
          </Button>
          <Button variant={variant} disabled>
            Disabled
          </Button>
          <Button variant={variant}>
            <Plus /> New page
          </Button>
          <Button variant={variant} size="sm">
            Small
          </Button>
          <Button variant={variant} size="xs">
            Extra small
          </Button>
        </Row>
      ))}
      <Row label="icon only">
        <IconButton tooltip="Settings" ariaLabel="Settings" variant="ghost">
          <Settings />
        </IconButton>
        <IconButton tooltip="Hover" ariaLabel="Hover" variant="ghost" data-force="hover">
          <Settings />
        </IconButton>
        <IconButton
          tooltip="Focus"
          ariaLabel="Focus"
          variant="ghost"
          data-force="focus focus-visible"
        >
          <Settings />
        </IconButton>
        <IconButton tooltip="Disabled" ariaLabel="Disabled" variant="ghost" disabled>
          <Settings />
        </IconButton>
        <IconButton tooltip="Outline" ariaLabel="Outline" variant="outline" size="icon-sm">
          <Trash2 />
        </IconButton>
        <IconButton tooltip="Small" ariaLabel="Small" variant="ghost" size="icon-xs">
          <Bold />
        </IconButton>
      </Row>
      <Row label="on, off and under the pointer">
        <Button variant="outline" size="sm" aria-pressed>
          Not
        </Button>
        <Button variant="outline" size="sm" aria-pressed data-force="hover">
          Not
        </Button>
        <Button variant="outline" size="sm" aria-pressed={false}>
          Not
        </Button>
        <IconButton tooltip="Bold" ariaLabel="Bold" variant="ghost" size="icon-xs" aria-pressed>
          <Bold />
        </IconButton>
        <IconButton
          tooltip="Bold"
          ariaLabel="Bold, hover"
          variant="ghost"
          size="icon-xs"
          aria-pressed
          data-force="hover"
        >
          <Bold />
        </IconButton>
        <IconButton
          tooltip="Italic"
          ariaLabel="Italic"
          variant="ghost"
          size="icon-xs"
          aria-pressed={false}
          data-force="hover"
        >
          <Italic />
        </IconButton>
      </Row>
      <Row label="loading">
        {(['default', 'sm', 'xs'] as const).flatMap((size) =>
          [false, true].map((loading) => (
            <Button key={`${size}-${loading}`} variant="outline" size={size} loading={loading}>
              <Plus />
              New page
            </Button>
          )),
        )}
        <Button>Save</Button>
        <Button loading>Save</Button>
        <IconButton tooltip="Settings" ariaLabel="Settings" variant="ghost" loading>
          <Settings />
        </IconButton>
      </Row>
    </>
  )
}
