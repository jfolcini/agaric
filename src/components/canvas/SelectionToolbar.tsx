/**
 * SelectionToolbar — the selected cards' shape and colour, and a `⋯` menu of what else is done to
 * them (#7214). It floats over the canvas in screen space, above the selection's box, placed by
 * direct style writes as the store changes, so a pan renders nothing. It is invisible while the
 * camera moves or a card is dragged (the viewport's `data-moving` and `data-dragging`) and absent
 * while a card's text is edited. A restyle of several cards is one write and one undo step
 * (`commit.ts`).
 *
 * It sits beside the viewport, not in it, so a key pressed on one of its controls never reaches
 * the canvas; Escape hands the keys back to the canvas, and Shift+F10 opens the menu here as it
 * does there. A finger cannot select a card yet, so on a touch screen it shows only for a
 * selection the keys made; its controls keep their 44 px targets.
 */

import { zoomTransform } from 'd3-zoom'
import { Circle, Diamond, Ellipsis, Square } from 'lucide-react'
import type React from 'react'
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'

import { beginGesture, commitGesture } from '@/components/canvas/commit'
import { type CardStyle, restyled } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { parseColor, parseShape } from '@/lib/canvas-props'
import { writeText } from '@/lib/clipboard'
import { getShortcutKeys, matchesShortcutBinding } from '@/lib/keyboard-config'
import { notify } from '@/lib/notify'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

/** What the canvas's own Shift+F10 asks of the toolbar. */
export interface ToolbarHandle {
  openMenu: () => void
}

export interface SelectionToolbarProps {
  store: CanvasStore
  pageId: string
  viewportRef: React.RefObject<HTMLDivElement | null>
  /** Open the editor in card `id`. */
  editText: (id: string) => void
  /** Send the selected cards to the Trash. */
  removeSelected: () => void
  ref?: React.Ref<ToolbarHandle>
}

const SHAPES = [
  ['rectangle', Square],
  ['ellipse', Circle],
  ['diamond', Diamond],
] as const

/** Space kept between the toolbar and the selection, and the viewport's edges. */
const GAP = 8

/**
 * The selection's shape and colour, and its card if it is one, `|`-joined: a string, so the
 * toolbar renders only when one of them changes. Shape and colour are `''` when the cards differ;
 * an absent colour is `none`.
 */
function selectionKey(store: CanvasStore): string {
  const shapes = new Set<string>()
  const colors = new Set<string>()
  for (const id of store.selection) {
    const card = store.cards.get(id)
    shapes.add(card?.shape ?? 'rectangle')
    colors.add(card?.color ?? 'none')
  }
  const one = (values: Set<string>) => (values.size === 1 ? [...values][0] : '')
  const [only = ''] = store.selection.size === 1 ? store.selection : []
  return `${one(shapes)}|${one(colors)}|${only}`
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi))

/** Keep the toolbar above the selection, or below it with no room above, inside the viewport. */
function usePlacement(
  store: CanvasStore,
  viewportRef: React.RefObject<HTMLDivElement | null>,
): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current
      const viewport = viewportRef.current
      const box = store.bounds(store.selection)
      if (!el || !viewport || !box) return
      const t = zoomTransform(viewport)
      const [w, h] = [el.offsetWidth, el.offsetHeight]
      const [vw, vh] = [viewport.clientWidth, viewport.clientHeight]
      const top = t.y + t.k * box.y - h - GAP
      const y = top >= GAP ? top : t.y + t.k * (box.y + box.h) + GAP
      const x = clamp(t.x + t.k * box.x, GAP, vw - w - GAP)
      el.style.transform = `translate(${x}px, ${clamp(y, GAP, vh - h - GAP)}px)`
    }
    place()
    const off = ['selection', 'scene', 'camera'].map((key) => store.subscribe(key, place))
    return () => off.forEach((unsubscribe) => unsubscribe())
  }, [store, viewportRef])
  return ref
}

function useRestyle(store: CanvasStore, pageId: string): (style: CardStyle) => void {
  return useCallback(
    (style) => {
      const gesture = beginGesture(store, store.selection, 'canvas.styleTooMany')
      if (gesture === null) return
      store.place([...gesture.snapshot.values()].map((card) => restyled(card, style)))
      void commitGesture(store, pageId, gesture, 'canvas.styleFailed')
    },
    [store, pageId],
  )
}

/** Shown while a card is selected; its menu's state goes with it. */
export function SelectionToolbar(props: SelectionToolbarProps): React.ReactElement | null {
  const { store } = props
  const subscribe = useCallback(
    (onChange: () => void) => store.subscribe('selection', onChange),
    [store],
  )
  const selected = useSyncExternalStore(subscribe, () => store.selection.size > 0)
  return selected ? <Toolbar {...props} /> : null
}

function Toolbar({
  store,
  pageId,
  viewportRef,
  editText,
  removeSelected,
  ref,
}: SelectionToolbarProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useImperativeHandle(ref, () => ({ openMenu: () => setOpen(true) }), [])
  const subscribe = useCallback(
    (onChange: () => void) => {
      const off = [store.subscribe('selection', onChange), store.subscribe('scene', onChange)]
      return () => off.forEach((unsubscribe) => unsubscribe())
    },
    [store],
  )
  const [shape = '', color = '', only = ''] = useSyncExternalStore(subscribe, () =>
    selectionKey(store),
  ).split('|')
  const placeRef = usePlacement(store, viewportRef)
  const restyle = useRestyle(store, pageId)
  return (
    <div
      ref={placeRef}
      role="toolbar"
      // Its controls take the focus; the toolbar only hears their keys.
      tabIndex={-1}
      aria-label={t('canvas.toolbarLabel')}
      className="absolute top-0 left-0 z-10 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-1.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md peer-data-dragging:invisible peer-data-moving:invisible"
      data-testid="canvas-toolbar"
      onKeyDown={(e) => {
        if (matchesShortcutBinding(e, 'canvasMenu')) setOpen(true)
        else if (e.key === 'Escape' && !open) viewportRef.current?.focus()
        else return
        e.preventDefault()
      }}
    >
      <ToggleGroup
        type="single"
        size="sm"
        aria-label={t('canvas.shapeLabel')}
        value={shape}
        onValueChange={(next) => {
          if (next !== '') restyle({ shape: parseShape(next) })
        }}
      >
        {SHAPES.map(([value, Icon]) => (
          <ToggleGroupItem
            key={value}
            value={value}
            aria-label={t(`canvas.shape.${value}`)}
            className="px-2"
          >
            <Icon aria-hidden className="size-4" />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <ColorSwatchPicker
        aria-label={t('canvas.colorLabel')}
        swatches={TAG_COLOR_PRESETS.map(({ name }) => ({
          value: name,
          label: t(`tagList.color.${name}`),
          color: `var(--accent-${name})`,
        }))}
        value={color === 'none' ? undefined : color}
        onValueChange={(next) => restyle({ color: parseColor(next) })}
        onClear={() => restyle({ color: null })}
        clearLabel={t('canvas.clearColor')}
      />
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <IconButton
            variant="ghost"
            size="icon-sm"
            ariaLabel={t('canvas.moreActions')}
            tooltip={t('canvas.moreActions')}
            shortcut={getShortcutKeys('canvasMenu')}
          >
            <Ellipsis aria-hidden />
          </IconButton>
        </PopoverTrigger>
        <CardMenu
          only={only === '' ? undefined : only}
          viewportRef={viewportRef}
          close={() => setOpen(false)}
          editText={editText}
          removeSelected={removeSelected}
        />
      </Popover>
    </div>
  )
}

interface CardMenuProps extends Pick<
  SelectionToolbarProps,
  'viewportRef' | 'editText' | 'removeSelected'
> {
  /** The selected card, when only one is. */
  only: string | undefined
  close: () => void
}

/**
 * The `⋯` menu. Closing it hands the keys back to the canvas, unless its row took the focus
 * elsewhere (the editor) or a press outside it put the focus where it landed.
 */
function CardMenu({
  only,
  viewportRef,
  close,
  editText,
  removeSelected,
}: CardMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const focusMoved = useRef(false)
  const choose =
    (run: () => void, movesFocus = false) =>
    () => {
      focusMoved.current = movesFocus
      close()
      run()
    }
  const copyLink = (id: string) => {
    writeText(`((${id}))`)
      .then(() => notify.success(t('palette.copyLinkSuccess')))
      .catch(() => notify.error(t('palette.copyFailed')))
  }
  return (
    <MenuPopoverContent
      align="end"
      className="w-48"
      aria-label={t('canvas.moreActions')}
      onPointerDownOutside={() => {
        focusMoved.current = true
      }}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        if (!focusMoved.current) viewportRef.current?.focus()
        focusMoved.current = false
      }}
    >
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {only !== undefined && (
          <>
            <li>
              <PopoverMenuItem onClick={choose(() => editText(only), true)}>
                {t('canvas.editText')}
              </PopoverMenuItem>
            </li>
            <li>
              <PopoverMenuItem onClick={choose(() => copyLink(only))}>
                {t('palette.actionCopyBlockLink')}
              </PopoverMenuItem>
            </li>
          </>
        )}
        <li>
          <PopoverMenuItem onClick={choose(removeSelected)}>{t('action.delete')}</PopoverMenuItem>
        </li>
      </ul>
    </MenuPopoverContent>
  )
}
