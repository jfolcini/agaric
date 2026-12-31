import { type RefObject, useCallback, useEffect, useEffectEvent, useRef } from 'react'

import { startTypeAhead, type TypeAhead } from '@/editor/type-ahead'
import { lastBlankLine } from '@/hooks/useJournalBlockCreation'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { formatDate } from '@/lib/date-utils'
import { editBlock } from '@/lib/edit-block'
import { createBlock } from '@/lib/ipc-helpers'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { isOverlayOpen } from '@/stores/back-handlers'
import { useJournalStore } from '@/stores/journal'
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
  handleAddBlock: (dateStr: string, found?: string) => Promise<boolean>
}

interface JournalAutoCreate {
  /** Forgets that `dateStr`'s page was made, once it has been deleted. */
  forgetAutoCreatedPage: (dateStr: string) => void
  /** `handleAddBlock` for a press in Day: one that starts an empty day keeps what is typed next. */
  addBlock: (dateStr: string) => Promise<boolean>
}

/** The letter `e` types, unless it is Space, which scrolls or presses, or `?`, which opens the shortcuts. */
function typedLetter(e: KeyboardEvent): string | null {
  if (e.isComposing || e.metaKey || e.key.length !== 1 || e.key === ' ') return null
  if ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph')) return null
  return matchesShortcutBinding(e, 'showShortcuts') ? null : e.key
}

const probe = (dateStr: string, spaceId: string) =>
  commands.getJournalPageByDate(dateStr, { kind: 'active', space_id: spaceId }).then(unwrap)

/** Puts `text` at the end of the day `dateStr`, one block a line, the first in its blank last one. */
async function writeLines(dateStr: string, spaceId: string, text: string): Promise<void> {
  const page = await probe(dateStr, spaceId)
  if (page === null) return
  const lines = text.split('\n')
  const blank = await lastBlankLine(page.id, spaceId)
  if (blank !== null) unwrap(await editBlock(blank, lines.shift() ?? '', { base: '' }))
  for (const content of lines) {
    await createBlock({ blockType: 'content', content, parentId: page.id, spaceId })
  }
  await getPageStore(page.id)?.getState().load()
}

/** The journal stays mounted across a space switch, and each space has its own page for a day. */
const claimKey = (spaceId: string | null, dateStr: string): string => `${spaceId}|${dateStr}`

/** The day a journal last made, or is making, and whether that worked. */
interface Making {
  claim: string
  created: Promise<boolean>
}

/** What every start of a day in one journal shares. */
interface Starts extends Pick<UseJournalAutoCreateOptions, 'spaceId' | 'handleAddBlock'> {
  makingRef: RefObject<Making | null>
  typeAheadRef: RefObject<TypeAhead | null>
}

interface DayStart {
  dateStr: string
  space: string
  /** The day's page, where it has one: `true` for one the journal shows by now. */
  findPage: () => Promise<{ id: string } | true | null>
  /**
   * The days are read, and this one has no page: one found now is a sync's, made since. Arriving
   * at a day does not know: the days read can still be the month's it came from.
   */
  looksEmpty?: boolean
  /** The letter that starts it. */
  typed?: string
}

/** Makes the day, or with `found`, the page it has already, a line there. */
function makeDay({ makingRef, spaceId, handleAddBlock }: Starts, dateStr: string, found?: string) {
  const claim = claimKey(spaceId, dateStr)
  // Rapid double presses fire two probes before either resolves; both see
  // "no page" and would each create one. The first resolution claims the
  // date; the second shares it.
  if (makingRef.current?.claim === claim) return makingRef.current.created
  // A day just made has the caret where its template puts it, not in its blank last line.
  useJournalStore.setState({ caretInBlankToday: false })
  const created = found === undefined ? handleAddBlock(dateStr) : handleAddBlock(dateStr, found)
  const day: Making = { claim, created }
  makingRef.current = day
  void day.created.then((done) => {
    if (!done && makingRef.current === day) makingRef.current = null
  })
  return day.created
}

/**
 * Creates the day unless `findPage` has it. What is typed from now on, after `typed`, is its first
 * line: the caret gets there only once the day is made and shown. A day that looked empty because
 * a sync has only just made its page gets the text as its last line.
 */
async function begin(
  starts: Starts,
  { dateStr, space, findPage, looksEmpty = false, typed }: DayStart,
): Promise<void> {
  const { typeAheadRef } = starts
  const made = findPage().then((page) => {
    if (page === null) return makeDay(starts, dateStr)
    if (page === true || !looksEmpty || !typeAheadRef.current?.typed()) return false
    return makeDay(starts, dateStr, page.id)
  })
  // The user left, or no line took the caret: the text is the day's last line all the same.
  const keep = (text: string) => {
    made
      .then((done) => (done ? writeLines(dateStr, space, text) : undefined))
      .catch((err: unknown) => {
        logger.warn('useJournalAutoCreate', 'keeping typed text failed', { dateStr }, err)
      })
  }
  let typeAhead: TypeAhead | null = null
  // A start that still listens has the letters before this press, and gets those after it. Text
  // typed into a field, as in the search opened over the journal, is the field's.
  if (!typeAheadRef.current?.listens() && !isEditableTarget(document.activeElement)) {
    typeAhead = startTypeAhead(typed, keep)
    typeAhead.handOver()
    typeAheadRef.current = typeAhead
  }
  try {
    if (await made) return
  } catch (err: unknown) {
    // The day stays without a page: another press, or "Add your first block", tries again.
    logger.warn('useJournalAutoCreate', 'journal page probe failed', { dateStr }, err)
  }
  typeAhead?.drop()
}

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
}: UseJournalAutoCreateOptions): JournalAutoCreate {
  const makingRef = useRef<Making | null>(null)
  const typeAheadRef = useRef<TypeAhead | null>(null)
  const start = { makingRef, typeAheadRef, spaceId, handleAddBlock }
  const startDay = useEffectEvent((day: DayStart) => begin(start, day))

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
    // A map this mount fetched is the probe's answer; skip the round trip.
    const fresh = freshPageMap()
    if (fresh?.has(dateStr)) return
    let cancelled = false
    const findPage = async () => {
      if (fresh != null) return null
      const page = await probe(dateStr, spaceId)
      return page ?? (cancelled || hasCreatedPage(dateStr) || null)
    }
    void startDay({ dateStr, space: spaceId, findPage })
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
      const findPage = () => probe(dateStr, spaceId)
      const looksEmpty = !loading && !hasMappedPage(dateStr)
      void startDay({ dateStr, space: spaceId, findPage, looksEmpty, typed: letter ?? '' })
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [mode, failed, loading, currentDate, spaceId, createdPages])

  // Another day opened before the caret came: what is typed now is not for this one.
  useEffect(() => () => void typeAheadRef.current?.drop(), [mode, currentDate, spaceId])

  // Once a claimed date's page is deleted, the claim would leave the create
  // shortcut dead on that empty day for the rest of the session.
  const forgetAutoCreatedPage = useCallback(
    (dateStr: string) => {
      if (makingRef.current?.claim !== claimKey(spaceId, dateStr)) return
      makingRef.current = null
      // It would take the key that starts the day again.
      typeAheadRef.current?.drop()
    },
    [spaceId],
  )

  const addBlock = (dateStr: string): Promise<boolean> => {
    if (spaceId === null || pageMap.has(dateStr) || createdPages.has(dateStr))
      return handleAddBlock(dateStr)
    // Deleted elsewhere since it was made: this press makes it again.
    makingRef.current = null
    return begin(start, { dateStr, space: spaceId, findPage: () => Promise.resolve(null) }).then(
      () => true,
    )
  }
  return { forgetAutoCreatedPage, addBlock }
}
