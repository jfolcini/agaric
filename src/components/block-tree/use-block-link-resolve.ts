/**
 * useBlockLinkResolve — scans loaded blocks for `[[ULID]]` page-link,
 * `((ULID))` block-ref and `#[ULID]` tag-ref tokens and batch-resolves any ids
 * not yet in the resolve cache.
 *
 * Pages + tags are preloaded by App.tsx via `useResolveStore.preload()`;
 * this hook fills the gap for block-link references (e.g. links to
 * Content blocks) and for tags the preload missed: its tag half reads
 * `tags_cache`, which the materializer fills in the background, so a tag an
 * import just created can be absent from it. `spaceId` is threaded through
 * both the cache-membership check and the `batchResolve` IPC so foreign-space
 * targets are filtered out and rendered as broken-link chips. Extracted
 * From BlockTree.tsx for.
 */

import { useEffect, useMemo, useRef } from 'react'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { resolveStoreTitle, titleRefIds, unresolvedBlockLabel } from '@/lib/block-title'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { printWaitsFor } from '@/lib/print-fill'
import { requireActiveScope } from '@/lib/space-scope'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

/**
 * Matches the `[[ULID]]` page-link token and the `((ULID))`
 * block-ref token in one pass (group 1), mirroring the backend's own `ULID_LINK_RE`
 * (`src-tauri/agaric-store/src/cache/mod.rs`), which the link reindexer
 * uses to populate `block_links` for either delimiter. Without the `((ULID))`
 * arm, a page whose refs are all `((ULID))` would mount with an empty resolve
 * store and render every one of them as broken/unresolved. One shared regex
 * rather than a second scan pass, so the two
 * token shapes cannot drift out of sync with each other or with the
 * backend's. Group 2 is the `#[ULID]` tag ref, whose chip otherwise reads its
 * name only from the preload.
 */
const ULID_LINK_RE =
  /(?:\[\[|\(\()([0-9A-Z]{26})(?:\\?\|[^\]\n]*)?(?:\]\]|\)\))|#\[([0-9A-Z]{26})\]/g

/**
 * Scan the provided blocks for `[[ULID]]` / `((ULID))` / `#[ULID]` tokens whose ids are
 * not yet cached for the active space. The cache is keyed by
 * `${spaceId}::${ulid}` so the membership check has to use
 * the same composite key — a bare-id lookup would treat a previous-
 * space cache hit as "already cached" and skip the (now space-scoped)
 * batch resolve, leaking the foreign title into the chip render. A cached
 * target's own title can name others (`shownTitle`), so those count too.
 */
export function collectUncachedLinkIds(
  blocks: ReadonlyArray<{ content: string | null }>,
  spaceId: string | null,
): Set<string> {
  const uncached = new Set<string>()
  const currentCache = useResolveStore.getState().cache
  for (const b of blocks) {
    if (!b.content) continue
    for (const m of b.content.matchAll(ULID_LINK_RE)) {
      const id = (m[1] ?? m[2]) as string
      const named = titleRefIds(currentCache.get(keyFor(spaceId, id))?.title ?? '')
      for (const ref of [id, ...named]) {
        if (!currentCache.has(keyFor(spaceId, ref))) uncached.add(ref)
      }
    }
  }
  return uncached
}

/**
 * Batch-resolve the given ids, and then the ones their titles name, and write
 * results back to the resolve store.
 * A page can link more targets than `batch_resolve` accepts in one call, so
 * the ids go in chunks of {@link MAX_BATCH_BLOCK_IDS}, one after another to
 * leave the reader pool to the rest of the app. Each chunk's failure is
 * logged and swallowed on its own, so the other chunks' answers still land.
 * Honours a cancellation predicate so the caller can drop an answer that no
 * longer applies.
 *
 * The resolve is scoped to the active `spaceId`. Foreign-space targets are
 * filtered out by the backend; we mark them as `deleted: true` placeholders
 * here so the chip's `resolveStatus` lookup hits a cached entry and renders
 * via the broken-link UX instead of the active default. With no active space
 * (store not hydrated) nothing is dispatched.
 */
export async function fetchAndCacheLinks(
  ids: ReadonlySet<string>,
  spaceId: string | null,
  isCancelled: () => boolean,
): Promise<void> {
  if (spaceId == null) return
  const all = [...ids]
  for (let i = 0; i < all.length; i += MAX_BATCH_BLOCK_IDS) {
    const chunk = all.slice(i, i + MAX_BATCH_BLOCK_IDS)
    try {
      const resolved = unwrap(
        await printWaitsFor(commands.batchResolve(chunk, requireActiveScope(spaceId))),
      )
      if (isCancelled()) return
      const store = useResolveStore.getState()
      const resolvedIds = new Set(resolved.map((r) => r.id))
      // Collapse the per-id writeback into a single batchSet so the
      // resolve cache is cloned and `version` is bumped at most once per
      // chunk (zero when everything was already cached), instead of
      // K+M full-Map clones + K+M version bumps. batchSet diffs-once /
      // clones-once / bumps-once and, like `set`, writes under
      // activeSpaceId() and caps via evictOldest — behaviour is preserved.
      const entries: Array<{ id: string; title: string; deleted: boolean; resolved?: boolean }> = []
      for (const r of resolved) {
        // One gate, `resolveStoreTitle`, shared with every other
        // seed writer (`@/lib/block-title`'s docblock enumerates them), so the
        // same block id reached by two paths produces the same bytes and
        // `batchSet`'s value diff sees a genuine no-op. A resolved-but-blank
        // `r.title` therefore gets the "Untitled" placeholder those seeders
        // use — not the `[[id…]]` broken-link shape, which is reserved below
        // for a target the backend didn't return at all.
        entries.push({
          id: r.id,
          title: resolveStoreTitle(r.block_type, r.title),
          deleted: r.deleted,
        })
      }
      // Every requested id the backend did not return is a
      // foreign-space (or genuinely unknown) target. Cache a deleted
      // placeholder so the chip's resolveStatus hits and the broken-link
      // styling fires; without this, an unknown id falls through to the
      // 'active' default and the chip silently renders as live.
      //
      // This writer stores `resolved: false`, and it is what the flag
      // exists for: an entry that stands for "nothing was returned" rather than
      // "here is the row" (`markMovedOut` writes the same), so a
      // resolved-but-BLANK row (a different thing entirely) is not confused
      // with it. The label is still stored so any direct `.title` reader agrees
      // with the resolvers, but it is `resolved` that consumers ask.
      for (const id of chunk) {
        if (resolvedIds.has(id)) continue
        entries.push({ id, title: unresolvedBlockLabel(id), deleted: true, resolved: false })
      }
      store.batchSet(entries)
    } catch (err) {
      logger.warn('BlockTree', 'Batch resolve failed for uncached block links', undefined, err)
    }
  }
  const { cache } = useResolveStore.getState()
  const named = all
    .flatMap((id) => titleRefIds(cache.get(keyFor(spaceId, id))?.title ?? ''))
    .filter((id) => !cache.has(keyFor(spaceId, id)))
  if (named.length > 0) await fetchAndCacheLinks(new Set(named), spaceId, isCancelled)
}

/**
 * Effect-only hook: scans loaded blocks for uncached `[[ULID]]` /
 * `((ULID))` / `#[ULID]` references and triggers a batch resolve. Returns nothing — results
 * land in `useResolveStore` and are read by chip renderers.
 *
 * Identity invariants: the effect re-fires only when the
 * blocks' ids+content actually change, NOT on every fresh `blocks`
 * array. The page store reallocates `s.blocks` to a new outer array on
 * every edit / reorder / indent, but `collectUncachedLinkIds` runs an
 * O(N x content-length) `matchAll(ULID_LINK_RE)` scan over every block;
 * re-running that on identity churn alone is wasted CPU. So we derive a
 * stable `contentSignature` (id + content per block) in a memo and key
 * the effect on it — mirroring `useExtraBlockProperties`'s `idSignature`
 * guard, but including content because `[[ULID]]` tokens live there.
 */
export function useBlockLinkResolve(
  blocks: ReadonlyArray<{ id: string; block_type: string; content: string | null }>,
): void {
  // `\0` (NUL) separates a block's id from its content and `\x01` (SOH)
  // separates blocks, so the join is unambiguous for any id/content —
  // no real content can collide a boundary. The signature is stable
  // across reallocations that change neither ids nor content (the common
  // keystroke-flush / indent / no-op refresh churn the page store emits),
  // so the full-page regex scan is skipped on those. It changes when any
  // block's id or content changes — including edits to blocks *without*
  // links, but that re-scan stays purely local CPU and the IPC remains
  // guarded by the uncached-id check.
  const contentSignature = useMemo(
    () => blocks.map((b) => `${b.id}\0${b.content ?? ''}`).join('\x01'),
    [blocks],
  )

  // `${spaceId}::${id}` keys asked for and not yet answered, so a
  // window that moves while they are in flight does not ask for them again.
  const inFlightRef = useRef(new Set<string>())

  useEffect(() => {
    async function resolveUncachedLinks(): Promise<void> {
      try {
        // These rows are live and current, so chips already showing one follow it.
        useResolveStore.getState().refreshCachedBlocks(blocks)
        const spaceId = useSpaceStore.getState().currentSpaceId
        const inFlight = inFlightRef.current
        const uncached = collectUncachedLinkIds(blocks, spaceId)
        for (const id of uncached) if (inFlight.has(keyFor(spaceId, id))) uncached.delete(id)
        if (uncached.size === 0) return
        const keys = [...uncached].map((id) => keyFor(spaceId, id))
        for (const key of keys) inFlight.add(key)
        try {
          // The answer stays right for its ids after the window moves or the
          // tree unmounts; only a space switch makes it wrong, since the store
          // writes it under the active space.
          await fetchAndCacheLinks(
            uncached,
            spaceId,
            () => useSpaceStore.getState().currentSpaceId !== spaceId,
          )
        } finally {
          for (const key of keys) inFlight.delete(key)
        }
      } catch (err) {
        logger.warn(
          'BlockTree',
          'Failed to scan blocks for uncached link references',
          undefined,
          err,
        )
      }
    }
    void resolveUncachedLinks()
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `blocks` is read inside the effect but keyed via `contentSignature`, which is recomputed from `blocks` in the memo above and changes iff some block's id/content changes. Depending on raw `blocks` would defeat the signature guard; a same-id/content reorder reallocation must NOT re-run the full-page scan.
  }, [contentSignature])
}
