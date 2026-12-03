/**
 * useCanvasAnnouncer — what a screen reader hears of a canvas (#7214), through the app's live
 * region (`announce`): a change of the selection, of cards or of a connector, and a move, a resize,
 * a delete or a connector added from the card menu once it is saved. A gesture is heard when it
 * ends, never per frame, and a selection that did not change is not heard at all.
 */

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { type CardResolvers, cardName } from '@/components/canvas/CardView'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'
import { announce } from '@/lib/announcer'
import { usePageBlockStoreApi } from '@/stores/page-blocks'

/** What is selected: cards, or one connector. */
export interface Selected {
  cards: ReadonlySet<string>
  edge: EdgeEnds | null
}

export interface CanvasAnnouncer {
  /** Select the cards `ids`, as `store.select` does, saying so if the selection changed. */
  select: (ids: Iterable<string>) => void
  /** Select connector `edge`, as `store.selectEdge` does, saying so if it was not selected. */
  selectEdge: (edge: EdgeEnds) => void
  /** What is selected now. */
  selected: () => Selected
  /** Say what is selected, if it is not what `prior` was. */
  since: (prior: Selected) => void
  /** Card `id`'s name, as a screen reader hears it: its first line. */
  name: (id: string) => string
  connected: (edge: EdgeEnds) => void
  moved: (count: number) => void
  resized: (id: string) => void
  deleted: (count: number) => void
  connectorDeleted: (edge: EdgeEnds) => void
}

const sameCards = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((id) => b.has(id))

const sameEdge = (a: EdgeEnds | null, b: EdgeEnds | null): boolean =>
  a?.source === b?.source && a?.target === b?.target

export function useCanvasAnnouncer(store: CanvasStore, resolve: CardResolvers): CanvasAnnouncer {
  const { t } = useTranslation()
  const pageStore = usePageBlockStoreApi()
  return useMemo(() => {
    const name = (id: string): string =>
      cardName(pageStore.getState().blocksById.get(id)?.content ?? '', resolve)
    const ends = ({ source, target }: EdgeEnds) => ({ source: name(source), target: name(target) })
    const selected = (): Selected => ({ cards: store.selection, edge: store.selectedEdge })
    const since = (prior: Selected): void => {
      const { cards, edge } = selected()
      if (sameEdge(edge, prior.edge) && sameCards(cards, prior.cards)) return
      const [only] = cards
      if (edge !== null) announce(t('canvas.connectorSelected', ends(edge)))
      else if (only === undefined) announce(t('announce.selectionCleared'))
      else if (cards.size === 1) announce(t('canvas.cardSelected', { name: name(only) }))
      else announce(t('canvas.cardsSelected', { count: cards.size }))
    }
    return {
      select: (ids) => {
        const prior = selected()
        store.select(ids)
        since(prior)
      },
      selectEdge: (edge) => {
        const prior = selected()
        store.selectEdge(edge)
        since(prior)
      },
      selected,
      since,
      name,
      connected: (edge) => announce(t('canvas.connectorAdded', ends(edge))),
      moved: (count) => announce(t('canvas.cardsMoved', { count })),
      resized: (id) => announce(t('canvas.cardResized', { name: name(id) })),
      deleted: (count) => announce(t('canvas.cardsDeleted', { count })),
      connectorDeleted: (edge) => announce(t('canvas.connectorDeleted', ends(edge))),
    }
  }, [store, resolve, pageStore, t])
}
