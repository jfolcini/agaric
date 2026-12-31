/**
 * useJournalBlockCreation — orchestrates the daily-journal page-create +
 * block-insert flow used by JournalPage's "add block" affordances and the
 * auto-create-on-mount path. The journal template is the backend's: a new
 * day is born with it, and this hook only places the caret in it.
 *
 * Kept out of `JournalPage.tsx` to keep the page component slim while preserving the
 * single-function ordering that handles atomic create-page-then-block,
 * optimistic state propagation and error rollback.
 *
 * Inputs:
 *  - `pageMap` — the `dateStr→pageId` lookup owned by the caller (so the
 *    hook can avoid creating a duplicate page when one already exists).
 *  - `onPageCreated` — called when a new page is inserted, so the
 *    caller's pageMap state can include the new entry without waiting
 *    for a refetch.
 *
 * Returns:
 *  - `createdPages` — locally-tracked dateStr→pageId for pages this
 *    hook just created in the active space (so `JournalPage.makeDayEntry` can render the
 *    BlockTree immediately, before any refetch lands). `pageMap` wins where it has the
 *    day: a sync can merge the created page onto another device's.
 *  - `handleAddBlock(dateStr)` — the orchestrator; idempotent against
 *    `pageMap`/`createdPages`, surface-level error reporting via notify.
 *    Resolves false when it added nothing. A page the day turned out to have, which `pageMap`
 *    does not know yet, is given as `found`.
 *  - `forgetCreatedPage(dateStr)` — drop a deleted page from `createdPages`,
 *    which would otherwise keep rendering it where the re-fetched `pageMap` has no page.
 */
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { getActiveRoving } from '@/editor/active-editor'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'
import { createBlock } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notifyPageAdded } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { parkEmptyPageSubtree } from '@/lib/prefetch-page-subtree'
import { requireActiveScope } from '@/lib/space-scope'
import { loadJournalTemplatePreview } from '@/lib/template-utils'
import { buildFlatTree, type FlatBlock } from '@/lib/tree-utils'
import { useBlockStore } from '@/stores/blocks'
import { addBlockAtEnd, blankTail } from '@/stores/empty-block-cleanup'
import { getPageStore } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

interface UseJournalBlockCreationOpts {
  pageMap: Map<string, string>
  /** Called when a new page is inserted into the database. */
  onPageCreated: (dateStr: string, pageId: string) => void
}

export interface UseJournalBlockCreationResult {
  /** dateStr→pageId for pages created locally in the active space (not yet in pageMap). */
  createdPages: Map<string, string>
  /**
   * Add a new block under `dateStr`'s page, creating the page if needed. False when it added
   * nothing: it failed, or the block another call is adding to that day is still blank. `found` is
   * the page the backend has for the day where the journal has not read it.
   */
  handleAddBlock: (dateStr: string, found?: string) => Promise<boolean>
  /** Forget `dateStr`'s locally-created page once it has been deleted. */
  forgetCreatedPage: (dateStr: string) => void
}

/** The blank block page `pageId` ends in, as the backend has it. */
export async function lastBlankLine(pageId: string, spaceId: string): Promise<string | null> {
  const { blocks } = unwrap(await commands.loadPageSubtree(pageId, requireActiveScope(spaceId)))
  return blankTail(buildFlatTree(blocks, pageId), pageId)
}

/** Shows page `pageId`, which the journal has not read, with the caret in a blank line at its end. */
async function writeOnFound(
  pageId: string,
  spaceId: string | null,
  show: () => void,
): Promise<void> {
  if (spaceId === null) throw new Error('No active space; cannot write on the journal page')
  const lineId =
    (await lastBlankLine(pageId, spaceId)) ??
    (await createBlock({ blockType: 'content', content: '', parentId: pageId, spaceId })).id
  show()
  // The journal can have read it meanwhile, without the new line.
  await getPageStore(pageId)?.getState().load()
  useBlockStore.getState().setFocused(lineId)
}

/**
 * Where the caret goes in the day `dateStr`, just made as page `pageId`: the block at the place of
 * the journal template's `{{cursor}}`, else its first block. The day itself no longer says, as the
 * backend takes the marker out.
 */
export async function templateCaretBlock(
  pageId: string,
  dateStr: string,
  first: BlockRow | undefined,
  spaceId: string | null,
): Promise<string | undefined> {
  if (first === undefined || spaceId == null) return first?.id
  try {
    const template = await loadJournalTemplatePreview(spaceId, dateStr)
    const caret = template?.findIndex((block) => block.caret) ?? -1
    if (caret < 1) return first.id
    const { blocks } = unwrap(await commands.loadPageSubtree(pageId, requireActiveScope(spaceId)))
    return buildFlatTree(blocks, pageId)[caret]?.id ?? first.id
  } catch (err) {
    logger.warn(
      'useJournalBlockCreation',
      'finding the caret of the template failed',
      { pageId },
      err,
    )
    return first.id
  }
}

/**
 * Put the caret in `blockId` of page `pageId`, unless a block of the page has it: the day may be on
 * screen, and written on, before its first block is known.
 */
function startWriting(pageId: string, blockId: string | undefined): void {
  const { focusedBlockId, setFocused } = useBlockStore.getState()
  const written = getPageStore(pageId)
    ?.getState()
    .blocksById.has(focusedBlockId ?? '')
  // `setFocused`, not a raw setState partial: it clears the selection as well.
  if (blockId && !written) setFocused(blockId)
}

/** The pages map of a space this journal has created no page in. */
const NO_CREATED_PAGES = new Map<string, string>()

function blocksOf(pageId: string | null): FlatBlock[] {
  return (pageId === null ? undefined : getPageStore(pageId)?.getState().blocks) ?? []
}

/**
 * The block `adding`, the first one of a day being made, takes text before its create answers. With
 * text in it, or with a line that Enter made below it, another press asks for the next one. A tap
 * leaves its editor open, which then holds text the store does not.
 */
function asksForNext(pageId: string | null, adding: FlatBlock | undefined): boolean {
  const blocks = blocksOf(pageId)
  const last = blocks.at(-1)
  if (last === undefined) return false
  if (last.id !== (adding ?? blocks[0])?.id) return true
  const roving = getActiveRoving()
  const text = roving?.activeBlockId === last.id ? roving.getMarkdown() : last.content
  return Boolean(text?.trim())
}

export function useJournalBlockCreation({
  pageMap,
  onPageCreated,
}: UseJournalBlockCreationOpts): UseJournalBlockCreationResult {
  const { t } = useTranslation()
  // Tied to the space the pages were created in: the journal stays mounted
  // across a space switch, and another space's day is not this one's.
  const activeSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [created, setCreated] = useState<{ spaceId: string | null; pages: Map<string, string> }>(
    () => ({ spaceId: activeSpaceId, pages: NO_CREATED_PAGES }),
  )
  const createdPages = created.spaceId === activeSpaceId ? created.pages : NO_CREATED_PAGES
  // In-flight guard, mirroring useJournalAutoCreate's #755
  // `autoCreatedRef` guard. `createdPages` is only updated AFTER the
  // page-create IPC settles, so two invocations for
  // the same dateStr fired before the first resolves (double-click on
  // "Add block") both see no pageId and both create a page (or, on the
  // existing-page branch, both create an empty block). Bail on the second
  // call while the first is still in flight for that space's date and its
  // block, held here once it is on screen, is blank.
  const inFlightRef = useRef(new Map<string, FlatBlock | undefined>())

  const handleAddBlock = useCallback(
    async (dateStr: string, found?: string) => {
      const currentSpaceId = useSpaceStore.getState().currentSpaceId
      const day = `${currentSpaceId}|${dateStr}`
      let pageId = pageMap.get(dateStr) ?? createdPages.get(dateStr) ?? null
      const inFlight = inFlightRef.current
      if (inFlight.has(day) && !asksForNext(pageId, inFlight.get(day))) return false
      inFlight.set(day, undefined)
      try {
        if (found !== undefined) {
          await writeOnFound(found, currentSpaceId, () => onPageCreated(dateStr, found))
          return true
        }
        const isNewPage = !pageId

        if (!pageId) {
          // Route page creation through `createPageInSpace`
          // so the new daily journal page lands with its `space` ref
          // property set atomically (CreateBlock + SetProperty in one tx).
          // The legacy `createBlock({ blockType: 'page' })` path leaked
          // unscoped pages that disappeared from the PageBrowser list.
          if (currentSpaceId == null) {
            // SpaceStore not yet hydrated — surface the failure instead
            // of silently creating an unscoped page (the symptom we are
            // fixing). The boot path normally hydrates space store
            // before Journal mounts; this branch is a defence-in-depth.
            throw new Error('No active space; cannot create journal page')
          }
          const newId = unwrap(await commands.createPageInSpace(null, dateStr, currentSpaceId))
          // Defensive: if the IPC returned a non-string (mock leak, schema
          // drift, …) treat it as a failure so we don't seed `createdPages`
          // with a non-string and render a phantom page.
          if (typeof newId !== 'string' || newId.length === 0) {
            throw new Error('createPageInSpace returned no page ULID')
          }
          // The date page now exists and displays as
          // `dateStr`. This hook never calls `useBlockResolve()`, so the bus
          // is its only route to the picker caches; without it a warm
          // `pagesListRef` cannot offer the journal day the user is looking
          // at. Published here rather than at the bottom of the `isNewPage`
          // branch on purpose: this is a cache notification, not a render
          // notification, so it does not re-render `JournalPage` and cannot
          // race `autoCreateFirstBlock` the way the deferred group below can.
          notifyPageAdded(newId, dateStr, currentSpaceId)
          pageId = newId
          // Page-render notification (`setCreated` /
          // `onPageCreated` / `useResolveStore.set`) is deferred to the
          // bottom of the `if (isNewPage)` branch below. Firing it here
          // would re-render JournalPage and mount BlockTree before this
          // function has finished seeding (or intentionally not seeding)
          // the page's first block. BlockTree's own `autoCreateFirstBlock`
          // effect would then race us, producing two `create_block` IPCs
          // for the same fresh page.
        }

        if (isNewPage) {
          // The backend copies the space's journal template under a
          // new day inside `create_page_in_space` (a date title names a day),
          // so the day renders what the backend created and nothing is
          // inserted here. DaySection mounts BlockTree only after
          // `createdPages` is updated, and the effect it runs on mount,
          // `autoCreateFirstBlock`, is the single owner of seed-block
          // creation: with the template it sees blocks and short-circuits;
          // with none it creates exactly one empty block and focuses it. A
          // second `createBlock` here would race it and produce two
          // blocks for the same fresh page.
          //
          // What the backend put on the day is probed before the render
          // notifications, so it is known by the time BlockTree mounts; a
          // failing probe costs the caret, never the day.
          let first: BlockRow | undefined
          let probed = false
          try {
            first = unwrap(await commands.firstChildForBlocks([pageId]))[pageId]
            probed = true
          } catch (err) {
            logger.warn('useJournalBlockCreation', 'first-child probe failed', { pageId }, err)
          }
          const caretId = await templateCaretBlock(pageId, dateStr, first, currentSpaceId)
          // A day the backend left empty (no journal template): BlockTree's
          // first load takes this instead of a `load_page_subtree` round trip.
          // Only after a successful probe: parking an empty subtree for a day
          // the backend seeded would make `autoCreateFirstBlock` add a block.
          if (probed && first === undefined && currentSpaceId != null)
            parkEmptyPageSubtree(currentSpaceId, pageId)
          onPageCreated(dateStr, pageId)
          useResolveStore.getState().set(pageId, dateStr, false)
          // The user has switched space since: the journal shows that one's days.
          if (useSpaceStore.getState().currentSpaceId !== currentSpaceId) return true
          setCreated((prev) => ({
            spaceId: currentSpaceId,
            pages: new Map(prev.spaceId === currentSpaceId ? prev.pages : []).set(
              dateStr,
              pageId as string,
            ),
          }))
          startWriting(pageId, caretId)
        } else {
          // The day's BlockTree is still creating its first block: that block
          // is the one asked for, so a second is not added under the caret.
          const seeding = getPageStore(pageId)?.getState().seeding
          const seeded = seeding ? await seeding : null
          if (seeded != null) {
            useBlockStore.getState().setFocused(seeded)
            return true
          }
          const store = getPageStore(pageId)?.getState()
          if (store) {
            const added = addBlockAtEnd(store, pageId)
            inFlight.set(day, blocksOf(pageId).at(-1))
            if (await added) return true
          }
          const spaceId = useSpaceStore.getState().currentSpaceId
          if (spaceId == null) throw new Error('No active space; cannot create block')
          const block = await createBlock({
            blockType: 'content',
            content: '',
            parentId: pageId,
            spaceId,
          })
          await getPageStore(pageId)?.getState().load()
          // setFocused, see `startWriting`.
          useBlockStore.getState().setFocused(block.id)
        }
        return true
      } catch (err) {
        logger.warn('useJournalBlockCreation', 'addBlock failed', undefined, err)
        notify.error(t('journal.addBlockFailed'))
        return false
      } finally {
        inFlight.delete(day)
      }
    },
    [createdPages, pageMap, onPageCreated, t],
  )

  const forgetCreatedPage = useCallback((dateStr: string) => {
    setCreated((prev) => {
      if (!prev.pages.has(dateStr)) return prev
      const pages = new Map(prev.pages)
      pages.delete(dateStr)
      return { ...prev, pages }
    })
  }, [])

  return { createdPages, handleAddBlock, forgetCreatedPage }
}
