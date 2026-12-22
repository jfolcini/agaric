import type { ReactElement } from 'react'

import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { Row } from '@/gallery/Row'

const STATES = ['TODO', 'DOING', 'DONE', 'CANCELLED', 'WAITING']

export function Tasks(): ReactElement {
  return (
    <>
      {STATES.map((state) => (
        <Row key={state} label={state}>
          <TaskMarkerButton blockId="" todoState={state} />
          <div data-force-button="focus focus-visible">
            <TaskMarkerButton blockId="" todoState={state} />
          </div>
        </Row>
      ))}
    </>
  )
}
