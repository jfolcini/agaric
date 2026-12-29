/**
 * ConnectMenu — the lists the card menu's *Connect to…* and *Connections* open in
 * its place: the keyboard's way to do what a drag from a side dot and a click on
 * a connector do.
 * *Connect to…* searches the page's other cards by name, in reading order, and marks those the
 * card already runs to, since one connector runs each way at most; *Connections* lists the
 * card's connectors, out and in, by the card at the other end. A connector whose other end is no
 * card is not drawn, so neither list offers it.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { beginGesture } from '@/components/canvas/commit'
import { cardsInReadingOrder } from '@/components/canvas/engine/reading-order'
import { drawnEdges } from '@/components/canvas/engine/scene'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'
import { storeConnector } from '@/components/canvas/engine/useConnectSession'
import type { CanvasAnnouncer } from '@/components/canvas/useCanvasAnnouncer'
import { EmptyState } from '@/components/common/EmptyState'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'

/**
 * Store a default connector from card `source` to card `target` through the dot's own write
 * (`storeConnector`), select it, and say so once it is saved. One connector runs each way at most,
 * so a card `source` already runs to has that connector selected, as a drop on it does.
 */
export function connectTo(
  store: CanvasStore,
  pageId: string,
  announcer: CanvasAnnouncer,
  source: string,
  target: string,
): void {
  const gesture = beginGesture(store, [source])
  if (gesture === null) return
  const saving = storeConnector(store, pageId, gesture, source, target)
  if (saving === null) {
    announcer.selectEdge({ source, target })
    return
  }
  store.selectEdge({ source, target })
  void saving.then((saved) => {
    if (saved) announcer.connected({ source, target })
  })
}

/** A list opened in the menu's place takes the focus, as the menu's own rows do when it opens. */
const focusOnMount = (el: HTMLElement | null): void => el?.focus()

/** Matches a card by its name alone (its keyword), never by its id (its value). */
const byName = (_id: string, search: string, keywords: string[] = []): number =>
  keywords.some((name) => name.toLocaleLowerCase().includes(search.toLocaleLowerCase())) ? 1 : 0

interface ListProps {
  store: CanvasStore
  /** The card the menu is for. */
  card: string
  /** A card's name, as the canvas names it to a screen reader. */
  name: (id: string) => string
}

export function ConnectToList({
  store,
  card,
  name,
  onChoose,
}: ListProps & { onChoose: (target: string) => void }): React.ReactElement {
  const { t } = useTranslation()
  const runsTo = store.cards.get(card)?.edges
  return (
    <Command label={t('canvas.searchCards')} filter={byName}>
      <CommandInput ref={focusOnMount} placeholder={t('canvas.searchCards')} />
      <CommandList>
        <CommandEmpty>{t('canvas.noCardsFound')}</CommandEmpty>
        {cardsInReadingOrder(store)
          .filter((id) => id !== card)
          .map((id) => (
            <CommandItem key={id} value={id} keywords={[name(id)]} onSelect={() => onChoose(id)}>
              <span className="truncate">{name(id)}</span>
              {runsTo?.has(id) === true && (
                <span className="ms-auto ps-2 text-xs text-muted-foreground">
                  {t('canvas.alreadyConnected')}
                </span>
              )}
            </CommandItem>
          ))}
      </CommandList>
    </Command>
  )
}

export function ConnectionsList({
  store,
  card,
  name,
  onChoose,
}: ListProps & { onChoose: (edge: EdgeEnds) => void }): React.ReactElement {
  const { t } = useTranslation()
  const rank = new Map(cardsInReadingOrder(store).map((id, i) => [id, i]))
  const edges = drawnEdges(store.cards, store.order)
    .filter(({ source, target }) => source === card || target === card)
    .map(({ source, target }) => ({
      source,
      target,
      at: rank.get(source === card ? target : source) ?? 0,
    }))
    // Out before in, for the two connectors between the same cards.
    .toSorted((a, b) => a.at - b.at || Number(a.target === card) - Number(b.target === card))
  if (edges.length === 0) {
    return (
      // Nothing here takes the focus, so the message does: Escape still closes the menu.
      <div ref={focusOnMount} tabIndex={-1} className="outline-none">
        <EmptyState compact headingLevel="p" message={t('canvas.noConnections')} />
      </div>
    )
  }
  return (
    <ul aria-label={t('canvas.connections')} className="m-0 flex list-none flex-col gap-0.5 p-0">
      {edges.map((edge, i) => (
        <li key={`${edge.source}>${edge.target}`}>
          <PopoverMenuItem
            ref={i === 0 ? focusOnMount : null}
            onClick={() => onChoose({ source: edge.source, target: edge.target })}
          >
            <span className="truncate">
              {edge.source === card
                ? t('canvas.connectionTo', { name: name(edge.target) })
                : t('canvas.connectionFrom', { name: name(edge.source) })}
            </span>
          </PopoverMenuItem>
        </li>
      ))}
    </ul>
  )
}
