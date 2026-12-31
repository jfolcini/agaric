import { useCallback, useEffect, useState } from 'react'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notifyTagAdded, subscribeToNameChanges } from '@/lib/name-change-bus'
import { dashedTagName } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { requireActiveScope } from '@/lib/space-scope'
import { usePageBlockStoreApi } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface TagEntry {
  id: string
  name: string
  /**
   * True when this tag reaches the block via inheritance
   * (`block_tag_inherited`) rather than a direct association. Inherited
   * (derived) chips render distinctly and are not directly removable. A
   * tag applied directly always wins over an inherited copy, so this is
   * only ever set for tags NOT in the direct set.
   */
  inherited?: boolean
}

export interface UseBlockTagsReturn {
  /** All available tags in the system */
  allTags: TagEntry[]
  /** Set of tag IDs applied directly to the current block (`block_tags`) */
  appliedTagIds: Set<string>
  /**
   * Set of tag IDs reaching the block via inheritance
   * (`block_tag_inherited`), excluding any tag that is also applied
   * directly (direct wins).
   */
  inheritedTagIds: Set<string>
  /** Loading state for initial tag fetch */
  loading: boolean
  /** Add an existing tag to the block */
  handleAddTag: (tagId: string) => Promise<void>
  /** Remove a tag from the block */
  handleRemoveTag: (tagId: string) => Promise<void>
  /** Create a new tag and optionally apply it to the block */
  handleCreateTag: (name: string) => Promise<void>
}

export function useBlockTags(blockId: string | null): UseBlockTagsReturn {
  const pageStore = usePageBlockStoreApi()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [allTags, setAllTags] = useState<TagEntry[]>([])
  const [appliedTagIds, setAppliedTagIds] = useState<Set<string>>(new Set())
  const [inheritedTagIds, setInheritedTagIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  // A sync or MCP write (an `invalidated` name change) can change the
  // catalogue and this block's tags.
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(
    () =>
      subscribeToNameChanges((change) => {
        if (change.kind === 'invalidated') setReloadKey((key) => key + 1)
      }),
    [],
  )

  // Load all available tags for the active space.
  // The listing requires an active space; there is no cross-space
  // listing. With no active space, short-circuit to an empty tag list rather
  // than invoking (which would throw in `requireActiveScope`).
  useEffect(() => {
    // Guard against a stale space's tag list resolving last and
    // clobbering the active space (cross-space leak). `cancelled` covers
    // the unmount / dep-change case; the `getState()` re-check additionally
    // defends a fast switch-back where the same in-flight run is stale but
    // its cleanup hasn't fired yet (the captured id no longer matches the
    // live store).
    let cancelled = false
    const capturedSpaceId = currentSpaceId
    if (!capturedSpaceId) {
      // oxlint-disable-next-line react/set-state-in-effect -- empties the tag list when no space is active, since tags cannot be listed cross-space; see #4407
      setAllTags([])
      return
    }
    // The no-limit listing: `listBlocks` stopped at the 50 oldest tags.
    commands
      .listAllTagsInSpace({ kind: 'active', space_id: capturedSpaceId })
      .then(unwrap)
      .then((rows) => {
        if (cancelled) return
        if (useSpaceStore.getState().currentSpaceId !== capturedSpaceId) return
        setAllTags(rows.map((row) => ({ id: row.tag_id, name: row.name })))
      })
      .catch((error) => {
        if (cancelled) return
        logger.error('useBlockTags', 'Failed to load all tags', undefined, error)
        notify.error(i18n.t('tags.loadFailed'), { id: 'tags-load-failed' })
      })
    return () => {
      cancelled = true
    }
  }, [currentSpaceId, reloadKey])

  // Load applied + inherited tags when blockId changes.
  // Direct (`block_tags`) and inherited (`block_tag_inherited`) tags are
  // fetched in parallel; a tag present in BOTH is treated as direct only
  // (direct wins, since a direct tag is removable) so it never renders as
  // a derived chip.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- clears the previous block's tag sets before the two per-block IPCs for the new `blockId` resolve; see #4407
    setAppliedTagIds(new Set())
    setInheritedTagIds(new Set())
    setLoading(blockId != null)
  }, [blockId])

  // Separate from the clear above so a `reloadKey` refetch keeps the chips on
  // screen until the fresh sets land.
  useEffect(() => {
    if (!blockId) return
    // Guard against an older block's tags resolving last and
    // overwriting the newer block after a fast blockId switch. `cancelled`
    // is tripped by the cleanup on every dep change / unmount, so any
    // in-flight response for the previous blockId is dropped.
    let cancelled = false
    Promise.all([
      commands.listTagsForBlock(blockId).then(unwrap),
      commands.listInheritedTagsForBlock(blockId).then(unwrap),
    ])
      .then(([directIds, inheritedIds]) => {
        if (cancelled) return
        const direct = new Set(directIds)
        setAppliedTagIds(direct)
        setInheritedTagIds(new Set(inheritedIds.filter((id) => !direct.has(id))))
        setLoading(false)
      })
      .catch((error) => {
        if (cancelled) return
        logger.error('useBlockTags', 'Failed to load tags for block', { blockId }, error)
        notify.error(i18n.t('tags.loadFailed'), { id: 'tags-load-failed' })
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [blockId, reloadKey])

  const handleAddTag = useCallback(
    async (tagId: string) => {
      if (!blockId) return
      const { rootParentId } = pageStore.getState()
      const recorded = holdUndo(rootParentId)
      try {
        const resp = unwrap(await commands.addTag(blockId, tagId))
        // Thread the appended op ref(s) so undo is ref-addressed.
        // `op_refs` is EMPTY on an idempotent no-op (tag already attached):
        // nothing was appended, so do NOT push an undo entry — and don't
        // invalidate redo history for an action that changed nothing.
        if (rootParentId && resp.op_refs.length > 0) {
          useUndoStore.getState().onNewAction(rootParentId, resp.op_refs)
        }
        setAppliedTagIds((prev) => new Set([...prev, tagId]))
        // Adding an inherited-only tag directly promotes it to a direct tag;
        // drop it from the inherited set so it doesn't render as a duplicate
        // chip (same React key) until the next blockId-change refetch.
        setInheritedTagIds((prev) => {
          if (!prev.has(tagId)) return prev
          const next = new Set(prev)
          next.delete(tagId)
          return next
        })
      } catch (error) {
        logger.error('useBlockTags', 'Failed to add tag', { blockId, tagId }, error)
        notify.error(i18n.t('tags.addFailed'))
      } finally {
        recorded()
      }
    },
    [blockId, pageStore],
  )

  const handleRemoveTag = useCallback(
    async (tagId: string) => {
      if (!blockId) return
      const { rootParentId } = pageStore.getState()
      const recorded = holdUndo(rootParentId)
      try {
        const resp = unwrap(await commands.removeTag(blockId, tagId))
        // See handleAddTag: skip the undo push on an idempotent
        // no-op (`op_refs` empty — the tag was not attached).
        if (rootParentId && resp.op_refs.length > 0) {
          useUndoStore.getState().onNewAction(rootParentId, resp.op_refs)
        }
        setAppliedTagIds((prev) => {
          const next = new Set(prev)
          next.delete(tagId)
          return next
        })
      } catch (error) {
        logger.error('useBlockTags', 'Failed to remove tag', { blockId, tagId }, error)
        notify.error(i18n.t('tags.removeFailed'))
      } finally {
        recorded()
      }
    },
    [blockId, pageStore],
  )

  const handleCreateTag = useCallback(
    async (name: string) => {
      // A new tag name holds no whitespace; the picker's Create row
      // shows this name.
      const dashed = dashedTagName(name)
      if (!dashed) return
      // Create the tag ATOMICALLY space-scoped (thread the active
      // spaceId) so the backend stamps `blocks.space_id` in the same
      // transaction as the CreateBlock op; a tag born an orphan would vanish
      // from the space-scoped Tags view unless later applied to a block.
      const spaceId = useSpaceStore.getState().currentSpaceId
      // No active space means no space to create the tag in.
      if (spaceId == null) {
        logger.error('useBlockTags', 'No active space; cannot create tag', {
          blockId,
          name: dashed,
        })
        notify.error(i18n.t('tags.createFailed'))
        return
      }
      let tagId: string
      // The app's end waits for this one too, or a quit here would create the tag and not apply it.
      const created = holdUndo(pageStore.getState().rootParentId)
      try {
        const resp = unwrap(
          await commands.createBlock('tag', dashed, null, null, requireActiveScope(spaceId), null),
        )
        tagId = resp.id
      } catch (error) {
        logger.error('useBlockTags', 'Failed to create tag', { blockId, name: dashed }, error)
        notify.error(i18n.t('tags.createFailed'))
        return
      } finally {
        created()
      }
      // The backend answers a name that already exists with that
      // tag, which may already be listed here or applied to this block.
      setAllTags((prev) =>
        prev.some((tag) => tag.id === tagId) ? prev : [...prev, { id: tagId, name: dashed }],
      )
      useResolveStore.getState().set(tagId, dashed, false)
      notifyTagAdded(tagId, dashed, spaceId)
      // `add_tag` rejects a tag that is already applied.
      if (!appliedTagIds.has(tagId)) await handleAddTag(tagId)
    },
    [appliedTagIds, blockId, handleAddTag, pageStore],
  )

  return {
    allTags,
    appliedTagIds,
    inheritedTagIds,
    loading,
    handleAddTag,
    handleRemoveTag,
    handleCreateTag,
  }
}
