import './custom.css'
import { useState } from 'react'

import type { Scene } from '../scene'
import { Minimap } from './Minimap'
import { CanvasStore } from './store'
import { useCanvasController } from './useCanvasController'
import { CardsLayer, EdgesLayer, GroupsLayer } from './views'

export function Canvas(props: { scene: Scene; cull: boolean; minimap: boolean }) {
  const { scene, cull, minimap } = props
  const [store] = useState(() => new CanvasStore(scene))
  const ctl = useCanvasController(store, scene, cull)
  const m = ctl.marquee
  const t = ctl.transform.current
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the canvas surface is an application widget: it takes pointer and key input itself, as React Flow's wrapper does
    <div
      ref={ctl.viewportRef}
      className="cv-viewport"
      role="application"
      aria-label="Canvas"
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- same widget: it must take focus to receive Delete, arrows and Escape
      tabIndex={0}
      data-zoom="near"
      onPointerDown={ctl.onPointerDown}
      onKeyDown={ctl.onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={ctl.worldRef} className="cv-world">
        <GroupsLayer store={store} ids={ctl.visible.groups} />
        <EdgesLayer store={store} cards={ctl.visible.cards} ghost={ctl.ghost} />
        <CardsLayer store={store} ids={ctl.visible.cards} />
        {m && (
          <div
            className="cv-marquee"
            style={{
              transform: `translate(${m.x}px, ${m.y}px)`,
              width: m.w,
              height: m.h,
              borderWidth: 1 / t.k,
            }}
          />
        )}
      </div>
      {minimap && (
        <Minimap
          store={store}
          transform={ctl.transform}
          onViewport={ctl.onViewport}
          panTo={ctl.panTo}
        />
      )}
      <div className="cv-controls">
        <button type="button" aria-label="Zoom in" onClick={() => ctl.zoomBy(1.25)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => ctl.zoomBy(0.8)}>
          −
        </button>
        <button type="button" aria-label="Fit view" onClick={ctl.fitView}>
          ⤢
        </button>
      </div>
    </div>
  )
}
