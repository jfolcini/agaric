import { useCallback, useEffect, useRef } from 'react'
import type { RefObject } from 'react'

import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { isPoolBusy, retryOnPoolBusy, unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'

/** Trailing debounce for the per-keystroke `saveDraft` cadence. */
const DRAFT_DEBOUNCE_MS = 2000

/**
 * Max-latency cap on the trailing debounce: continuous typing resets the timer
 * on every keystroke, so without a cap an uninterrupted run never persists a
 * draft row and a webview kill loses the whole run. Once a save has been
 * pending longer than this, it fires immediately instead of re-arming.
 */
export const DRAFT_MAX_LATENCY_MS = 5000

/**
 * Autosave hook for block draft content.
 *
 * Driven by a change SIGNAL (`onContentChange`, called from the editor's
 * `update` event via EditableBlock), not a mirrored `liveContent` prop. The
 * signal only (re)arms timers; the block's markdown is serialized ON DEMAND from
 * the live roving editor (`rovingEditorRef`) at debounce-fire time and at every
 * flush (unmount, background/close), so typing pays no per-keystroke serialize
 * or React commit.
 *
 * Debounces `saveDraft` calls with a 2-second interval while the user is
 * typing. The persisted draft row is flushed (written as an `edit_block` op
 * and removed from the drafts table) ONLY when `blockId` changes to another
 * block or the component unmounts while still focused — never per keystroke
 * (the flush effect is keyed on `blockId` alone, so content changes while the
 * same block stays focused can never trigger a flush; an older persisted draft
 * row is simply superseded by later `saveDraft` writes).
 *
 * Blur is deliberately NOT a flush path: when `blockId` goes to null the
 * caller's blur handler (`useEditorBlur`) has already saved the editor
 * content via `edit_block` and called `discardDraft()`, so flushing here
 * would race that delete and could resurrect stale content as an op.
 *
 * Call `discardDraft()` after a successful normal save to remove the draft
 * row without flushing it as an op.
 *
 * A version counter prevents a previously-dispatched `saveDraft` that completes
 * after `discardDraft` from resurrecting the draft.
 *
 * `discardDraft` ALSO records the block id in a synchronous `discardedRef` set.
 * The flush effect's cleanup skips any discarded block, whether the cleanup is
 * driven by a re-render-to-null (blur) or by a bare unmount that coincides with
 * blur while `isFocused` is still true (so `blockIdRef` still holds the id).
 * Otherwise the ~2s-stale debounced draft could be flushed as the LATEST
 * `edit_block` op while `discardDraft`'s `deleteDraft` is still backing off on
 * `pool_busy`. (The version counter alone is insufficient: every normal save
 * cycle bumps it too.) A genuine fresh save clears the marker, so a real edit
 * made after a discard is not suppressed.
 *
 * Every IPC call here is wrapped in {@link retryOnPoolBusy}: the sqlx
 * connection pool can transiently return `pool_busy` under load, and a short
 * backoff lets autosave ride out that blip silently rather than logging a
 * misleading "saveDraft failed" warning on every key release.
 */
export function useDraftAutosave(
  blockId: string | null,
  rovingEditorRef: RefObject<RovingEditorHandle>,
  /** The page store's `editInFlight`. */
  editInFlight: (blockId: string) => boolean,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const blockIdRef = useRef(blockId)
  // oxlint-disable-next-line react/refs -- render-phase mirror kept as is: it decides which block a draft save or discard targets, and moving the write to a layout effect changes what a read before this commit's layout effects sees, a timing change on a data-loss path that a lint fix should not take on; see #4406
  blockIdRef.current = blockId
  // The live editor is serialized ON DEMAND (only at debounce-fire / flush
  // time). `readLive` reads the markdown from whatever the roving editor
  // currently holds; callers guard block identity so a cross-block read never
  // lands under the wrong id. `isEditorEmpty` is a CHEAP structural check (no
  // serialize) used for clear-detection.
  const readLive = useCallback(
    (): string => rovingEditorRef.current?.getMarkdown() ?? '',
    [rovingEditorRef],
  )
  const readBaseline = useCallback(
    (): string | undefined => rovingEditorRef.current?.storedMarkdown,
    [rovingEditorRef],
  )
  // The `baseText` a save of `id` would send now, which boot and the flush
  // replay the draft's change from, so a peer's edit of the block survives.
  // None while an edit of the block is unanswered, as the store's `edit`
  // decides: the stored text has not moved to that edit's yet, and a replay
  // from it would write that edit's change twice.
  const baseOf = useCallback(
    (id: string): string | null => (editInFlight(id) ? null : (readBaseline() ?? null)),
    [editInFlight, readBaseline],
  )
  const readActiveBlockId = useCallback(
    (): string | null | undefined => rovingEditorRef.current?.activeBlockId,
    [rovingEditorRef],
  )
  const isEditorEmpty = useCallback(
    (): boolean => rovingEditorRef.current?.editor?.isEmpty ?? true,
    [rovingEditorRef],
  )
  // Whether this block has been observed holding non-empty content during the
  // current focus session, so `onContentChange` can distinguish a genuine "user
  // cleared the text" transition (non-empty → empty) from a block that merely
  // STARTED empty (fresh focus / refocus, or a switch landing on an empty
  // block). Reset on every block change by the reset effect below.
  const hadContentRef = useRef(false)
  const versionRef = useRef(0)
  // Per-block "discarded" markers. Set synchronously by `discardDraft`,
  // consulted by the flush effect's cleanup to skip the flush, and cleared by a
  // genuine fresh save (so a later real edit is not suppressed).
  const discardedRef = useRef<Set<string>>(new Set())
  // When the current continuous typing run first armed a (since-reset) debounce
  // timer, for the max-latency cap; null when no save is pending.
  const pendingSinceRef = useRef<number | null>(null)
  // Blocks this hook has written a draft row for that no delete or flush has
  // removed since. A tick whose text a commit stored skips its save only when
  // none is left: a row holding text since reverted to the committed text would
  // be replayed over it at boot.
  const draftRowIdsRef = useRef<Set<string>>(new Set())
  const saveDraftRow = (id: string, md: string, base: string | null) => {
    draftRowIdsRef.current.add(id)
    return retryOnPoolBusy(() => commands.saveDraft(id, md, base).then(unwrap))
  }
  const deleteDraftRow = (id: string) => {
    draftRowIdsRef.current.delete(id)
    return retryOnPoolBusy(() => commands.deleteDraft(id).then(unwrap))
  }

  /**
   * Discard the current block's draft: cancel any pending save, mark the
   * block discarded, and fire `deleteDraft`. Defined ahead of the effects so
   * the empty-content path in `onContentChange` can reuse it.
   *
   * Takes the target id explicitly so the empty-content path can discard the
   * block it observed in render.
   *
   * When the caller dispatched a save during this discard (blur's
   * `edit_block`), it passes the save's outcome promise (`edit` resolves
   * `false` on failure, never rejects). The cancel + discarded marker stay
   * synchronous, but the row DELETE is deferred until the outcome resolves
   * true: deleting concurrently with a failing save would destroy both copies
   * of the typed text (store rollback + hard row DELETE, nothing left for
   * boot-time `flush_all_drafts`). On failure the row is kept and the exact
   * failed content is re-saved so recovery works even when no debounce tick
   * ever wrote a row, with no base: an edit sent before the failed one may
   * have landed since.
   */
  const discardDraftFor = (
    id: string,
    saveOutcome?: Promise<boolean | void>,
    failedContent?: string,
  ) => {
    versionRef.current++ // invalidate any pending save
    if (timerRef.current) clearTimeout(timerRef.current)
    pendingSinceRef.current = null
    // Mark this block discarded so the flush effect's cleanup skips the flush
    // even if an unmount coincides with blur (blockIdRef still set).
    discardedRef.current.add(id)
    if (!saveOutcome) {
      deleteDraftRow(id).catch((err: unknown) => {
        logger.warn('useDraftAutosave', 'deleteDraft failed during discard', { blockId: id }, err)
      })
      return
    }
    const capturedVersion = versionRef.current
    void saveOutcome
      .catch((err: unknown) => {
        // Store actions resolve false rather than reject; treat an escaped
        // rejection as a failed save (keep the row — the safe direction).
        logger.warn(
          'useDraftAutosave',
          'save outcome rejected during discard',
          { blockId: id },
          err,
        )
        return false as const
      })
      .then((ok) => {
        // Newer activity (a fresh debounced save after a refocus) supersedes
        // this discard — deleting now could destroy the newer draft row.
        if (versionRef.current !== capturedVersion) return
        if (ok === false) {
          logger.warn('useDraftAutosave', 'save failed — keeping draft row for recovery', {
            blockId: id,
          })
          if (failedContent) {
            saveDraftRow(id, failedContent, null).catch((err: unknown) => {
              logger.warn(
                'useDraftAutosave',
                'draft re-save after failed save failed',
                { blockId: id },
                err,
              )
            })
          }
          return
        }
        deleteDraftRow(id).catch((err: unknown) => {
          logger.warn('useDraftAutosave', 'deleteDraft failed during discard', { blockId: id }, err)
        })
      })
  }
  // Mirror `discardDraftFor` into a ref so the memoized `onContentChange` can
  // call the latest version without listing it as a dep (which would churn its
  // identity every render and force EditableBlock to re-register the signal).
  // `discardDraftFor` only touches refs + stable imports, so this is safe.
  const discardDraftForRef = useRef(discardDraftFor)
  // oxlint-disable-next-line react/refs -- render-phase mirror, written alongside `blockIdRef` for the same reason; see that line's note
  discardDraftForRef.current = discardDraftFor

  // The debounced-saveDraft driver: `onContentChange` is called from the
  // editor's `update` change SIGNAL (via EditableBlock) on every keystroke. It
  // only (re)arms a timer — NO per-keystroke serialize, NO React commit. The
  // markdown is serialized ON DEMAND (`readLive`) when the timer fires.
  //
  // It must never flush: that would fire one write-lock-acquiring `flush_draft`
  // IPC per keystroke.
  const onContentChange = useCallback(() => {
    const id = blockIdRef.current
    if (!id) return

    // Emptying a block's text must NOT leave the previous draft row behind (a
    // hard kill would resurrect it as old text at boot via `flush_all_drafts` →
    // `edit_block`). Detect the clear via the CHEAP structural `isEditorEmpty`
    // check (no serialize) so this stays off the per-keystroke hot path.
    if (isEditorEmpty()) {
      // Discard ONLY on a genuine clear: this block was observed non-empty and
      // is now empty. A block that merely STARTED empty has no user-authored row
      // to drop, and a discard there would set the discarded marker and wrongly
      // suppress a later unmount flush. `discardDraftFor` cancels the pending
      // timer and resets the max-latency clock.
      if (hadContentRef.current) {
        hadContentRef.current = false
        discardDraftForRef.current(id)
      } else {
        // Nothing to persist; drop any pending save for the now-empty block.
        if (timerRef.current) clearTimeout(timerRef.current)
        pendingSinceRef.current = null
      }
      return
    }
    hadContentRef.current = true

    const capturedVersion = ++versionRef.current

    // Max-latency cap: a trailing debounce alone never fires during
    // continuous typing (every keystroke resets it). Once a save has been
    // pending longer than DRAFT_MAX_LATENCY_MS, fire immediately instead of
    // re-arming — so a webview kill mid-run loses at most the cap window.
    if (pendingSinceRef.current === null) pendingSinceRef.current = Date.now()
    const overdue = Date.now() - pendingSinceRef.current >= DRAFT_MAX_LATENCY_MS

    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(
      () => {
        if (versionRef.current !== capturedVersion) return // stale — discardDraft was called
        pendingSinceRef.current = null
        // Serialize the live editor at FIRE time. Guard block identity: if the
        // roving editor switched away between arming and firing, the live doc
        // holds another block's content — skip rather than persist it under
        // `id` (blur/persistUnmount own the outgoing block's save).
        const re = rovingEditorRef.current
        if (!re || re.activeBlockId !== id) return
        const md = readLive()
        if (!md) return
        // A real edit for this block clears any prior "discarded" marker so an
        // unmount can flush what is typed after it, whether or not this tick
        // writes a row.
        discardedRef.current.delete(id)
        if (md === readBaseline() && !draftRowIdsRef.current.has(id)) return
        draftRowIdsRef.current.add(id)
        retryOnPoolBusy(() => commands.saveDraft(id, md, baseOf(id)).then(unwrap), {
          onRetry: (attempt) => {
            logger.debug('useDraftAutosave', 'retrying saveDraft (pool_busy)', {
              blockId: id,
              attempt,
            })
          },
        }).catch((err: unknown) => {
          // After exhausting the pool_busy retries the helper bubbles the last
          // error untouched, so `database` / exhausted `pool_busy` both land
          // here. Log only: autosave is best-effort.
          const label = isPoolBusy(err)
            ? 'saveDraft exhausted pool_busy retries'
            : 'saveDraft failed'
          logger.warn('useDraftAutosave', label, { blockId: id }, err)
        })
      },
      overdue ? 0 : DRAFT_DEBOUNCE_MS,
    )
  }, [baseOf, isEditorEmpty, readBaseline, readLive, rovingEditorRef])

  // Per-block reset. A block change (or unmount) starts a fresh typing run for
  // the max-latency cap and clear-detection, and cancels any pending debounce so
  // it never fires against a superseded block.
  useEffect(() => {
    pendingSinceRef.current = null
    hadContentRef.current = false
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [blockId])

  // Flush on block change / unmount only. Keyed on `blockId` alone so content
  // changes can never re-trigger it.
  //
  // The cleanup distinguishes its three trigger paths via `blockIdRef`, which
  // the render-phase assignment above has already updated to the NEXT value by
  // the time a re-render-driven cleanup runs:
  // - blur (`blockId` → null): ref is null → skip. `useEditorBlur` has
  //   already saved via `edit_block` and called `discardDraft()`.
  // - block switch (`blockId` → other id): ref is non-null → flush the
  //   OLD block (the closure-captured `blockId`).
  // - unmount while focused: no re-render happened, ref still holds this
  //   `blockId` → flush it, or delete its row when the live content equals
  //   the committed baseline. (Unmount while blurred never registers a
  //   cleanup — the effect early-returns on null.)
  //
  // The flush is also skipped when this block was discarded
  // (`discardedRef.current.has(blockId)`): the unmount-coincides-with-blur case
  // leaves `blockIdRef` holding the id, which the null-ref check would not
  // catch, and the stale draft would race `discardDraft`'s in-flight
  // `deleteDraft`.
  useEffect(() => {
    if (!blockId) return
    // Capture the discarded-marker Set up front: it is mutated in place
    // (add/delete) and never reassigned, so the cleanup observes the latest
    // membership without reading `discardedRef.current` directly at teardown.
    const discarded = discardedRef.current
    const draftRowIds = draftRowIdsRef.current
    return () => {
      if (blockIdRef.current === null) return
      if (discarded.has(blockId)) return
      // Final save of the latest live content before the flush, scoped to the
      // UNMOUNT-WHILE-FOCUSED path only (`blockIdRef.current === blockId`),
      // where the editor genuinely still holds this block's document (children
      // unmount before the ancestor that owns `useEditor`, so it is still
      // alive). On a block switch the roving editor has ALREADY re-mounted the
      // NEW block, so serializing it would flush `edit_block(oldBlock,
      // newBlockText)`; that path flushes the stored row untouched, since
      // `useEditorBlur`/`persistUnmount` already persisted the old block's
      // content on the way out.
      //
      // On the unmount path the debounced `saveDraft` row may be up to ~2 s
      // behind the editor, so the LATEST live content must land in
      // `block_drafts` BEFORE `flush_draft_inner`'s `BEGIN IMMEDIATE` reads the
      // row. The write pool has two connections and Tauri spawns each command
      // as an independent async task, so two un-awaited calls could run in
      // either order (e.g. `saveDraft` in its `pool_busy` backoff while
      // `flushDraft` takes the free connection and reads the OLD row). So we
      // CHAIN: the flush is dispatched only once the save's IPC promise has
      // resolved.
      //
      // Empty content is handled by `onContentChange`'s discard path, which sets
      // the discarded marker (and `readLive()` returning '' also short-circuits
      // the save below).
      const isUnmountWhileFocused = blockIdRef.current === blockId
      // The view's unmount leave (`persistUnmount`) already left the block,
      // and it disposes of the row once its save settles.
      if (isUnmountWhileFocused && readActiveBlockId() !== blockId) return
      const latest = isUnmountWhileFocused ? readLive() : ''
      // Unchanged since the last durable commit: flushing would append an
      // `edit_block` with unchanged content. Drop the row instead, since a
      // debounced row may hold text the user has since undone.
      if (latest && latest === readBaseline()) {
        deleteDraftRow(blockId).catch((err: unknown) => {
          logger.warn('useDraftAutosave', 'deleteDraft of unchanged block failed', { blockId }, err)
        })
        return
      }
      const ensureSaved = latest
        ? saveDraftRow(blockId, latest, baseOf(blockId)).catch((err: unknown) => {
            logger.warn('useDraftAutosave', 'final saveDraft before flush failed', { blockId }, err)
          })
        : Promise.resolve()
      draftRowIds.delete(blockId)
      void ensureSaved.then(() =>
        retryOnPoolBusy(() => commands.flushDraft(blockId).then(unwrap)).catch((err: unknown) => {
          logger.warn('useDraftAutosave', 'flushDraft failed', { blockId }, err)
        }),
      )
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on `blockId` ALONE so content changes can never re-trigger the flush. `readLive` and `readBaseline` are referentially stable (memoized on the stable `rovingEditorRef`), so listing them would not change re-run behavior; both are read on demand at cleanup time.
  }, [blockId])

  // Background/close flush of the live content. The debounced draft row is the
  // ONLY crash/kill safety net, and a trailing debounce means it can be missing
  // (continuous typing resets the timer on every keystroke) or ~2s stale when
  // the OS backgrounds-then-kills the webview (mobile) or the window is torn
  // down. While a block is focused, persist the latest live content the moment
  // the page is hidden (visibilitychange) or unloading (pagehide) so boot-time
  // `flush_all_drafts` can recover it. Fire-and-forget: the process may die at
  // any moment, and the IPC completes on the Rust side once dispatched.
  useEffect(() => {
    if (!blockId) return
    const persistLatest = () => {
      // Guard block identity: only persist when the roving editor is still
      // mounted on THIS block, otherwise the live document belongs to another
      // block and would be saved under the wrong id.
      const re = rovingEditorRef.current
      if (!re || re.activeBlockId !== blockId) return
      const latest = readLive()
      if (!latest) return
      // As the debounce tick: stored text needs no row, unless one is left to write over.
      if (latest === readBaseline() && !draftRowIdsRef.current.has(blockId)) return
      saveDraftRow(blockId, latest, baseOf(blockId)).catch((err: unknown) => {
        logger.warn('useDraftAutosave', 'background flush saveDraft failed', { blockId }, err)
      })
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') persistLatest()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', persistLatest)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', persistLatest)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on `blockId` ALONE; `rovingEditorRef` (stable ref) and `readLive` / `readBaseline` (memoized on it) are read on demand inside `persistLatest` and are referentially stable, so listing them would not change re-run behavior.
  }, [blockId])

  /**
   * Call after a normal save to discard the draft without flushing. Pass the
   * save's outcome promise (and the content it saved) to defer the row
   * DELETE until the save committed — see {@link discardDraftFor}.
   */
  const discardDraft = (saveOutcome?: Promise<boolean | void>, failedContent?: string) => {
    if (blockIdRef.current) discardDraftFor(blockIdRef.current, saveOutcome, failedContent)
  }

  return { discardDraft, onContentChange }
}
