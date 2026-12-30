import { useCallback, useEffect, useEffectEvent, useRef } from 'react'

import { startTypeAhead, type TypeAhead } from '@/editor/type-ahead'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { formatDate } from '@/lib/date-utils'
import { createBlock } from '@/lib/ipc-helpers'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { isOverlayOpen } from '@/stores/back-handlers'
import { getPageStore } from '@/stores/page-blocks'

interface UseJournalAutoCreateOptions {
  loading: boolean
  /** The days' pages could not be read: the view says so, and has no line to write in. */
  failed: boolean
  mode: string
  currentDate: Date
  /**
   * Active space ULID, or `null` when no space is active. `getJournalPageByDate`
   * is required-active (b1), so both effects below skip the probe entirely when
   * this is `null` rather than dispatching a scope with no active space.
   */
  spaceId: string | null
  /** Pages this React tree just created (not yet visible to the backend index). */
  createdPages: Map<string, string>
  /** The journal's `dateStr → pageId` map for the range on screen. */
  pageMap: Map<string, string>
  /**
   * `useCalendarPageDates().fetchedThisMount`: when the map is this
   * mount's own round trip, it already answers the `get_journal_page_by_date`
   * probe, so the mount path creates (or not) from it directly.
   */
  pageMapFetchedThisMount: boolean
  /**
   * Whether the space has a journal template (`undefined` while it loads). With
   * one, today is not created on arrival: the journal shows the template and
   * creates the day when the user starts writing in it.
   */
  hasJournalTemplate: boolean | undefined
  /** Resolves false when it created nothing. */
  handleAddBlock: (dateStr: string) => Promise<boolean>
}

/** The letter `e` types, unless it is Space, which scrolls or presses, or `?`, which opens the shortcuts. */
function typedLetter(e: KeyboardEvent): string | null {
  if (e.isComposing || e.metaKey || e.key.length !== 1 || e.key === ' ') return null
  if ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph')) return null
  return matchesShortcutBinding(e, 'showShortcuts') ? null : e.key
}

const probe = (dateStr: string, spaceId: string) =>
  commands.getJournalPageByDate(dateStr, { kind: 'active', space_id: spaceId }).then(unwrap)

/** Appends `text` to the day `dateStr`, one block a line. */
async function writeLines(dateStr: string, spaceId: string, text: string): Promise<void> {
  const page = await probe(dateStr, spaceId)
  if (page === null) return
  for (const content of text.split('\n')) {
    await createBlock({ blockType: 'content', content, parentId: page.id, spaceId })
  }
  await getPageStore(page.id)?.getState().load()
}

/** The journal stays mounted across a space switch, and each space has its own page for a day. */
const claimKey = (spaceId: string | null, dateStr: string): string => `${spaceId}|${dateStr}`

export function useJournalAutoCreate({
  loading,
  failed,
  mode,
  currentDate,
  spaceId,
  createdPages,
  pageMap,
  pageMapFetchedThisMount,
  hasJournalTemplate,
  handleAddBlock,
}: UseJournalAutoCreateOptions): (dateStr: string) => void {
  /** The space and date this hook last created, or is creating, and whether that worked. */
  const autoCreatedRef = useRef<{ claim: string; created: Promise<boolean> } | null>(null)
  const createPage = useEffectEvent((dateStr: string): Promise<boolean> => {
    const claim = claimKey(spaceId, dateStr)
    // Rapid double presses fire two probes before either resolves; both see
    // "no page" and would each create one. The first resolution claims the
    // date; the second shares it.
    if (autoCreatedRef.current?.claim === claim) return autoCreatedRef.current.created
    const created = handleAddBlock(dateStr)
    autoCreatedRef.current = { claim, created }
    void created.then((done) => {
      if (!done && autoCreatedRef.current?.created === created) autoCreatedRef.current = null
    })
    return created
  })

  const typeAheadRef = useRef<TypeAhead | null>(null)
  /**
   * Creates the day `dateStr` unless `findPage` has it. What is typed from now on, after `typed`,
   * is its first line: the caret gets there only once the day is made and shown.
   */
  const startDay = useEffectEvent(
    async (
      dateStr: string,
      space: string,
      findPage: () => Promise<unknown>,
      typed?: string,
    ): Promise<void> => {
      // Only Enter starts a day again while the last start still listens, and it has no text then.
      typeAheadRef.current?.drop()
      const made = findPage().then(async (page) => page == null && (await createPage(dateStr)))
      // The user left, or no line took the caret: the text is the day's last line all the same.
      const keep = (text: string) => {
        made
          .catch(() => {})
          .then(() => writeLines(dateStr, space, text))
          .catch((err: unknown) => {
            logger.warn('useJournalAutoCreate', 'keeping typed text failed', { dateStr }, err)
          })
      }
      // Text typed into a field, as in the search opened over the journal, is the field's.
      const typeAhead = isEditableTarget(document.activeElement)
        ? null
        : startTypeAhead(typed, keep)
      typeAhead?.handOver()
      typeAheadRef.current = typeAhead
      try {
        if (await made) return
      } catch (err: unknown) {
        // The day stays without a page: another press, or "Add your first block", tries again.
        logger.warn('useJournalAutoCreate', 'journal page probe failed', { dateStr }, err)
      }
      typeAhead?.drop()
      if (typeAheadRef.current === typeAhead) typeAheadRef.current = null
    },
  )

  // Auto-create *today*'s page on mount when the journal opens in daily mode.
  // Follow-up: the prior behaviour fired on every date change, which
  // silently created an empty journal page for any past or future day the
  // user merely navigated to. Restricting to today scopes the
  // create-on-arrival affordance to the case users actually want — landing
  // on the journal and finding today's page ready to type into — and leaves
  // backfilling old dates to the keys below or the `Add block` button.
  //
  // The page state is read, not depended on: re-running whenever the page map
  // changed re-created today's page the moment the user deleted it.
  // It is read again when the probe lands, because the user may have created
  // the page through "Add your first block" while the probe was out.
  const hasCreatedPage = useEffectEvent((dateStr: string) => createdPages.has(dateStr))
  const hasMappedPage = useEffectEvent((dateStr: string) => pageMap.has(dateStr))
  const freshPageMap = useEffectEvent(() => (pageMapFetchedThisMount ? pageMap : null))
  useEffect(() => {
    if (loading) return
    if (hasJournalTemplate !== false) return
    if (mode !== 'daily') return
    // b1 — no active space → skip the required-active probe (no auto-create).
    if (spaceId == null) return
    const dateStr = formatDate(currentDate)
    if (dateStr !== formatDate(new Date())) return
    if (hasCreatedPage(dateStr)) return
    // A letter typed while the days were still read has started it.
    if (typeAheadRef.current !== null) return
    // A map this mount fetched is the probe's answer; skip the round trip.
    const fresh = freshPageMap()
    if (fresh?.has(dateStr)) return
    let cancelled = false
    void startDay(dateStr, spaceId, async () => {
      if (fresh != null) return null
      const page = await probe(dateStr, spaceId)
      return page ?? (cancelled || hasCreatedPage(dateStr) || null)
    })
    return () => {
      cancelled = true
    }
  }, [loading, hasJournalTemplate, mode, currentDate, spaceId])

  // Writing in an empty day: a letter starts its first line and is in it, Enter starts it blank.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (mode !== 'daily' || failed) return
      // b1 — no active space → the keys are a no-op (required-active probe).
      if (spaceId == null) return
      const dateStr = formatDate(currentDate)
      if (createdPages.has(dateStr)) return
      if (e.defaultPrevented || isEditableTarget(e.target) || isOverlayOpen()) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('li[data-block-id]')) return
      const letter = typedLetter(e)
      if (letter === null) {
        // Enter on a focused control is its activation; claiming it swallows the click.
        if (e.key === 'Enter' && target?.closest('button, a, [role="radio"]')) return
        if (!matchesShortcutBinding(e, 'createJournalBlock')) return
      } else if (hasMappedPage(dateStr)) return
      e.preventDefault()
      // Asked per press: the page map can be older than the day.
      void startDay(dateStr, spaceId, () => probe(dateStr, spaceId), letter ?? '')
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [mode, failed, currentDate, spaceId, createdPages])

  // Another day opened before the caret came: what is typed now is not for this one.
  useEffect(
    () => () => {
      typeAheadRef.current?.drop()
      typeAheadRef.current = null
    },
    [mode, currentDate, spaceId],
  )

  // Once a claimed date's page is deleted, the claim would leave the create
  // shortcut dead on that empty day for the rest of the session.
  return useCallback(
    (dateStr: string) => {
      if (autoCreatedRef.current?.claim === claimKey(spaceId, dateStr))
        autoCreatedRef.current = null
    },
    [spaceId],
  )
}
