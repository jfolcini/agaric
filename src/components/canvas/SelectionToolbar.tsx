/**
 * SelectionToolbar — the selected cards' shape and colour, and a `⋯` menu of what else is done to
 * them, and the floating box it shares with a selected connector's (`ConnectorToolbar`).
 * It floats over the canvas in screen space, above the box of the cards it is for and clear of
 * their connect dots, placed by direct style writes as the store changes, so a pan renders
 * nothing. It is invisible while a drag pans the canvas, a zoom animates or a card is dragged (the
 * viewport's `data-moving` and `data-dragging`); a wheel pan only carries it along. It is absent
 * while a card's text is edited. A restyle of several cards is one write and one undo step
 * (`commit.ts`).
 *
 * It sits beside the viewport, not in it, so a key pressed on one of its controls never reaches
 * the canvas. A mouse press on it keeps the focus where it was, as the editor's toolbars do, so
 * the canvas keeps its keys after a pick; the keyboard reaches it by Alt+F10 or F6
 * (`focusToolbar`), and Escape hands the keys back with the selection kept. Shift+F10 or the Menu
 * key opens the menu here as on the canvas. For a single card the menu also connects it to another
 * card and lists its connectors (`ConnectMenu`), the keyboard's twins of a side dot and a click on
 * a connector. On a touch screen its controls keep their 44 px targets, it stands further off,
 * clear of the dots' hit areas, and a hold on a card opens the menu (`useCanvasGestures`). A touch
 * phone only views the canvas (`viewOnly`): there the toolbar of a single selected card holds one
 * button, *Edit in Blocks view*, close to the card, which has no dots, and a larger selection has
 * none.
 */

import { zoomTransform } from 'd3-zoom'
import type { TFunction } from 'i18next'
import { Circle, Diamond, Ellipsis, Square } from 'lucide-react'
import type React from 'react'
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'

import { beginGesture, commitGesture } from '@/components/canvas/commit'
import { dotReach } from '@/components/canvas/ConnectDots'
import { connectTo, ConnectionsList, ConnectToList } from '@/components/canvas/ConnectMenu'
import { type CardStyle, restyled } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import type { CanvasAnnouncer } from '@/components/canvas/useCanvasAnnouncer'
import { bubbleMenuClass } from '@/components/FormattingToolbar/toolbar-config'
import { Button } from '@/components/ui/button'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverAnchor, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { TextPoint } from '@/editor/click-caret'
import { takesEmoji } from '@/editor/insert-emoji'
import { useIsTouch } from '@/hooks/useIsTouch'
import { parseColor, parseShape } from '@/lib/canvas-props'
import { writeText } from '@/lib/clipboard'
import { getShortcutKeys, matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'
import { cn } from '@/lib/utils'
import { usePageBlockStoreApi } from '@/stores/page-blocks'

/** Whether `e` opens the menu: Shift+F10, or the Menu key as the outline's block menu takes it. */
export const opensMenu = (e: React.KeyboardEvent): boolean =>
  matchesShortcutBinding(e, 'canvasMenu') || e.key === 'ContextMenu'

/**
 * Give the first control of the toolbar shown in `surface` the focus, as Alt+F10 or F6 does: Tab
 * on the canvas walks its cards, so this is the keyboard's way in. False if the focus did not land.
 */
export function focusToolbar(surface: Element | null): boolean {
  // A toggle group's tab stop is the group itself until one of its items had the focus: it hands
  // the focus on to its checked item.
  const first = surface?.querySelector<HTMLElement>(
    '[role="toolbar"] [tabindex="0"], [role="toolbar"] button:not([tabindex]):not(:disabled)',
  )
  first?.focus()
  // A toolbar hidden while a card is dragged or the camera moves takes no focus.
  return first?.contains(document.activeElement) === true
}

/** What the canvas's own Shift+F10 asks of the toolbar. */
export interface ToolbarHandle {
  /**
   * Open the menu, at its button or where a right click asked for it (`at`); `caret` is the
   * right-clicked place in the card's text.
   */
  openMenu: (caret?: TextPoint | null, at?: { clientX: number; clientY: number }) => void
}

export interface SelectionToolbarProps {
  store: CanvasStore
  pageId: string
  viewportRef: React.RefObject<HTMLDivElement | null>
  /** Names the cards in the menu's lists, and says what its choices select and connect. */
  announcer: CanvasAnnouncer
  /** Open the editor in card `id`. */
  editText: (id: string) => void
  /** Open the editor in card `id` at `caret`, else at its end, and the emoji picker over it. */
  insertEmoji: (id: string, caret: TextPoint | null) => void
  /** Show the page's outline at card `id`, where the page offers it. */
  openInOutline?: ((id: string) => void) | undefined
  /** Send the selected cards to the Trash. */
  removeSelected: () => void
  /** On a touch screen: have taps add cards to the selection. */
  selectMore?: (() => void) | undefined
  /** On a touch phone: offer only the outline, where the card is edited. */
  viewOnly?: boolean
  ref?: React.Ref<ToolbarHandle>
}

const SHAPES = [
  ['rectangle', Square],
  ['ellipse', Circle],
  ['diamond', Diamond],
] as const

/** Space kept between the toolbar and the viewport's edges, and past the selection or its dots. */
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

/**
 * Keep the toolbar above the box of the cards `around` names, or below it with no room above,
 * `clearance` screen pixels off it, and inside the viewport.
 */
function usePlacement(
  store: CanvasStore,
  viewportRef: React.RefObject<HTMLDivElement | null>,
  around: (store: CanvasStore) => Iterable<string>,
  clearance: number,
): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current
      const viewport = viewportRef.current
      const box = store.bounds(around(store))
      if (!el || !viewport || !box) return
      const t = zoomTransform(viewport)
      const [w, h] = [el.offsetWidth, el.offsetHeight]
      const [vw, vh] = [viewport.clientWidth, viewport.clientHeight]
      const top = t.y + t.k * box.y - h - clearance
      const y = top >= GAP ? top : t.y + t.k * (box.y + box.h) + clearance
      const x = clamp(t.x + t.k * box.x, GAP, vw - w - GAP)
      el.style.transform = `translate(${x}px, ${clamp(y, GAP, vh - h - GAP)}px)`
    }
    place()
    const off = ['selection', 'scene', 'camera'].map((key) => store.subscribe(key, place))
    return () => off.forEach((unsubscribe) => unsubscribe())
  }, [store, viewportRef, around, clearance])
  return ref
}

/** The accents a card or a connector takes, as `ColorSwatchPicker` swatches. */
export const accentSwatches = (t: TFunction) =>
  TAG_COLOR_PRESETS.map(({ name }) => ({
    value: name,
    label: t(`tagList.color.${name}`),
    color: `var(--accent-${name})`,
  }))

/** One choice of a toggle group, named in a tooltip as well as to a screen reader. */
export function Choice({
  value,
  label,
  children,
}: {
  value: string
  label: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* The `sm` height by hand: `size="sm"` finds an item by its `data-slot`, which the
            tooltip's trigger takes over. */}
        <ToggleGroupItem value={value} aria-label={label} className="px-2 py-0.5">
          {children}
        </ToggleGroupItem>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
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
  if (!selected) return null
  return props.viewOnly === true ? <OutlineToolbar {...props} /> : <Toolbar {...props} />
}

/** A touch phone's toolbar, of the one card selected: the way to where it is edited. */
function OutlineToolbar({
  store,
  viewportRef,
  announcer,
  openInOutline,
}: SelectionToolbarProps): React.ReactElement | null {
  const { t } = useTranslation()
  const subscribe = useCallback(
    (onChange: () => void) => store.subscribe('selection', onChange),
    [store],
  )
  const only = useSyncExternalStore(subscribe, () =>
    store.selection.size === 1 ? (store.selection.values().next().value ?? null) : null,
  )
  if (only === null || !openInOutline) return null
  return (
    <Frame
      store={store}
      viewportRef={viewportRef}
      label={announcer.name(only)}
      around={selectedCards}
      dots={false}
    >
      <Button variant="ghost" size="sm" onClick={() => openInOutline(only)}>
        {t('canvas.editInOutline')}
      </Button>
    </Frame>
  )
}

interface FrameProps extends Pick<SelectionToolbarProps, 'store' | 'viewportRef'> {
  label: string
  /** The cards the toolbar stands over; a stable function, as the placement effect keys on it. */
  around: (store: CanvasStore) => Iterable<string>
  /** Open the `⋯` menu, for a toolbar that has one. */
  openMenu?: () => void
  /** Whether the menu is open, and so takes Escape itself. */
  menuOpen?: boolean
  /** Whether the canvas draws connect dots, which the toolbar then stands clear of. */
  dots?: boolean
  children: React.ReactNode
}

/** The floating box both toolbars share, and what its keys and a press on it do. */
export function Frame({
  store,
  viewportRef,
  label,
  around,
  openMenu,
  menuOpen = false,
  dots = true,
  children,
}: FrameProps): React.ReactElement {
  const reach = dotReach(useIsTouch())
  const placeRef = usePlacement(store, viewportRef, around, (dots ? reach : 0) + GAP)
  // The toolbar lies over the canvas, not in it: the wheel goes on to it. Not in React, whose wheel
  // listeners cannot keep the webview from zooming itself.
  useEffect(() => {
    const el = placeRef.current
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      viewportRef.current?.dispatchEvent(new WheelEvent('wheel', e))
    }
    el?.addEventListener('wheel', onWheel, { passive: false })
    return () => el?.removeEventListener('wheel', onWheel)
  }, [placeRef, viewportRef])
  return (
    <div
      ref={placeRef}
      role="toolbar"
      // Its controls take the focus; the toolbar only hears their keys.
      tabIndex={-1}
      aria-label={label}
      // Under the page's own popovers, which `bubbleMenuClass`'s `z-50` would cover.
      className={cn(
        bubbleMenuClass,
        'absolute top-0 left-0 z-10 max-w-[calc(100%-1rem)] flex-wrap gap-1.5 p-1 text-popover-foreground peer-data-dragging:invisible peer-data-moving:invisible',
      )}
      data-testid="canvas-toolbar"
      onPointerDown={(e) => {
        // A finger's press keeps its default, which a scroll or the tooltip's long press needs. So
        // does a press in the menu, which bubbles here from its portal: the search places its caret.
        if (
          e.pointerType !== 'touch' &&
          e.target instanceof Node &&
          e.currentTarget.contains(e.target)
        )
          e.preventDefault()
      }}
      onKeyDown={(e) => {
        if (openMenu && opensMenu(e)) openMenu()
        else if (e.key === 'Escape' && !menuOpen) viewportRef.current?.focus()
        else return
        e.preventDefault()
      }}
    >
      {children}
    </div>
  )
}

const selectedCards = (store: CanvasStore): Iterable<string> => store.selection

function Toolbar({
  store,
  pageId,
  viewportRef,
  announcer,
  editText,
  insertEmoji,
  openInOutline,
  removeSelected,
  selectMore,
  ref,
}: SelectionToolbarProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [caret, setCaret] = useState<TextPoint | null>(null)
  // What the menu opens at in place of its button.
  const [place, setPlace] = useState<DOMRect | null>(null)
  const placeRef = useMemo(
    () => place && { current: { getBoundingClientRect: () => place } },
    [place],
  )
  const openMenu: ToolbarHandle['openMenu'] = (point = null, at) => {
    setCaret(point)
    setPlace(at ? new DOMRect(at.clientX, at.clientY, 0, 0) : null)
    setOpen(true)
  }
  useImperativeHandle(ref, () => ({ openMenu }))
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
  const restyle = useRestyle(store, pageId)
  return (
    <Frame
      store={store}
      viewportRef={viewportRef}
      label={t('canvas.toolbarLabel')}
      around={selectedCards}
      openMenu={() => openMenu()}
      menuOpen={open}
    >
      <ToggleGroup
        type="single"
        aria-label={t('canvas.shapeLabel')}
        value={shape}
        onValueChange={(next) => {
          if (next !== '') restyle({ shape: parseShape(next) })
        }}
      >
        {SHAPES.map(([value, Icon]) => (
          <Choice key={value} value={value} label={t(`canvas.shape.${value}`)}>
            <Icon aria-hidden className="size-4" />
          </Choice>
        ))}
      </ToggleGroup>
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <ColorSwatchPicker
        aria-label={t('canvas.colorLabel')}
        swatches={accentSwatches(t)}
        value={color === 'none' ? undefined : color}
        onValueChange={(next) => restyle({ color: parseColor(next) })}
        onClear={() => restyle({ color: null })}
        clearLabel={t('canvas.clearColor')}
        tooltips
      />
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <Popover open={open} onOpenChange={(next) => (next ? openMenu() : setOpen(false))}>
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
        {placeRef && <PopoverAnchor virtualRef={placeRef} />}
        <CardMenu
          align={place ? 'start' : 'end'}
          only={only === '' ? undefined : only}
          store={store}
          pageId={pageId}
          announcer={announcer}
          viewportRef={viewportRef}
          close={() => setOpen(false)}
          editText={editText}
          insertEmoji={(id) => insertEmoji(id, caret)}
          openInOutline={openInOutline}
          removeSelected={removeSelected}
          selectMore={selectMore}
        />
      </Popover>
    </Frame>
  )
}

interface CardMenuProps extends Pick<
  SelectionToolbarProps,
  | 'store'
  | 'pageId'
  | 'announcer'
  | 'viewportRef'
  | 'editText'
  | 'openInOutline'
  | 'removeSelected'
  | 'selectMore'
> {
  /** The selected card, when only one is. */
  only: string | undefined
  insertEmoji: (id: string) => void
  close: () => void
  align: 'start' | 'end'
}

/**
 * The `⋯` menu, or the list one of its rows opened in its place (`ConnectMenu`). Closing it hands
 * the keys back to the canvas, unless its row took the focus elsewhere (the editor) or a press
 * outside it put the focus where it landed.
 */
function CardMenu({
  only,
  store,
  pageId,
  announcer,
  viewportRef,
  close,
  editText,
  insertEmoji,
  openInOutline,
  removeSelected,
  align,
  selectMore,
}: CardMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const focusMoved = useRef(false)
  const deleteHintId = useId()
  const [list, setList] = useState<'connectTo' | 'connections' | null>(null)
  const choose =
    (run: () => void, movesFocus = false) =>
    () => {
      focusMoved.current = movesFocus
      close()
      run()
    }
  const pageStore = usePageBlockStoreApi()
  const copyLink = (id: string) => {
    writeText(`((${id}))`)
      .then(() => notify.success(t('palette.copyLinkSuccess')))
      .catch((err: unknown) => {
        logger.warn('CanvasView', 'Failed to copy the card’s link', { id }, err)
        notify.error(t('palette.copyFailed'))
      })
  }
  return (
    <MenuPopoverContent
      align={align}
      className={list === null ? 'w-48' : 'w-64'}
      aria-label={t('canvas.moreActions')}
      onPointerDownOutside={() => {
        focusMoved.current = true
      }}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        if (!focusMoved.current) viewportRef.current?.focus()
        focusMoved.current = false
        setList(null)
      }}
    >
      {only !== undefined && list === 'connectTo' ? (
        <ConnectToList
          store={store}
          card={only}
          name={announcer.name}
          onChoose={(target) => choose(() => connectTo(store, pageId, announcer, only, target))()}
        />
      ) : only !== undefined && list === 'connections' ? (
        <ConnectionsList
          store={store}
          card={only}
          name={announcer.name}
          onChoose={(edge) => choose(() => announcer.selectEdge(edge))()}
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {only !== undefined && (
            <>
              <li>
                <PopoverMenuItem onClick={choose(() => editText(only), true)}>
                  {t('canvas.editText')}
                </PopoverMenuItem>
              </li>
              {takesEmoji(pageStore.getState().blocksById.get(only)?.content ?? '') && (
                <li>
                  <PopoverMenuItem onClick={choose(() => insertEmoji(only))}>
                    {t('contextMenu.insertEmoji')}
                  </PopoverMenuItem>
                </li>
              )}
              <li>
                <PopoverMenuItem onClick={() => setList('connectTo')}>
                  {t('canvas.connectTo')}
                </PopoverMenuItem>
              </li>
              <li>
                <PopoverMenuItem onClick={() => setList('connections')}>
                  {t('canvas.connections')}
                </PopoverMenuItem>
              </li>
              {openInOutline && (
                <li>
                  {/* The outline replaces the canvas, and its editor takes the focus. */}
                  <PopoverMenuItem onClick={choose(() => openInOutline(only), true)}>
                    {t('canvas.openInOutline')}
                  </PopoverMenuItem>
                </li>
              )}
              <li>
                <PopoverMenuItem onClick={choose(() => copyLink(only))}>
                  {t('palette.actionCopyBlockLink')}
                </PopoverMenuItem>
              </li>
            </>
          )}
          {selectMore && (
            <li>
              <PopoverMenuItem onClick={choose(selectMore)}>
                {t('canvas.selectMore')}
              </PopoverMenuItem>
            </li>
          )}
          <li>
            {/* Its blocks' children go with it, which a canvas never shows. A visible line rather
                than a tooltip: a tooltip opened by focus would take the menu's first Escape. */}
            {only !== undefined && <Separator className="my-1" />}
            <PopoverMenuItem
              tone="destructive"
              onClick={choose(removeSelected)}
              aria-describedby={deleteHintId}
            >
              {t('action.delete')}
            </PopoverMenuItem>
            <p id={deleteHintId} className="m-0 px-2 pb-1 text-xs text-muted-foreground">
              {t('canvas.deleteHint')}
            </p>
          </li>
        </ul>
      )}
    </MenuPopoverContent>
  )
}
