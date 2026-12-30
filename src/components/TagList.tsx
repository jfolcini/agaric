/**
 * TagList — lists all tag blocks with create, rename & delete capability.
 *
 * One field finds a tag as you type and offers to create the name no tag has.
 * A row opens its tag; colour, rename and delete are in its ⋮ (`TagRowMenu`).
 *
 * The list renders only the rows near the viewport, like the other
 * list views, so a vault with thousands of tags opens at the cost of a few
 * dozen rows. Tab still walks every tag: focusing a button in an overscan row
 * scrolls the viewport, which moves the window.
 */

import { useVirtualizer } from '@tanstack/react-virtual'
import { Plus, Tag } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { RenameDialog } from '@/components/dialogs/RenameDialog'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { TagRowMenu } from '@/components/TagList/TagRowMenu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ListItem, listCardVariants } from '@/components/ui/list-item'
import { ViewListScrollArea } from '@/components/ui/scroll-area'
import { SearchInput } from '@/components/ui/search-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useFocusNear } from '@/hooks/useFocusNear'
import { useTagColors } from '@/hooks/useTagColors'
import { isConflict, isValidation, unwrap, validationCode } from '@/lib/app-error'
import type { TagCacheRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { untitledOr } from '@/lib/block-title'
import { editBlock } from '@/lib/edit-block'
import { takenNameReason } from '@/lib/error-display'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { createBlock } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import {
  invalidateNameCaches,
  notifyTagAdded,
  notifyTagRemoved,
  notifyTagRenamed,
  subscribeToNameChanges,
} from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { buildPageTree, type PageTreeNode } from '@/lib/page-tree'
import { PREFERENCES, type TagSort, usePreference } from '@/lib/preferences'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { requireActiveScope } from '@/lib/space-scope'
import { foldAsciiUppercase } from '@/lib/sqlite-collation'
import { tagColorStyle } from '@/lib/tag-colors'
import { renameNested } from '@/stores/nested-rename'
import { renamePage, renameTagPagePartner } from '@/stores/page-rename'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { withoutStep } from '@/stores/undo'

/** Under a desktop `ListItem` row (45 px measured); `measureElement` corrects it. */
const estimateTagRowHeight = (): number => 40

/**
 * A row of the name tree: a tag under the name it is nested in, or a name
 * tags are nested under that no tag holds (`projects` with only
 * `projects/web`).
 */
interface TagRow {
  key: string
  depth: number
  /** The last segment of the name, which the indent completes; the whole name in a flat list. */
  label: string
  tag: TagCacheRow | undefined
}

const byName = new Intl.Collator().compare

/** The tags by name, nested as the Pages view nests page namespaces, each under its parent name. */
function tagRows(tags: readonly TagCacheRow[]): TagRow[] {
  const byId = new Map(tags.map((tag) => [tag.tag_id, tag]))
  const rows: TagRow[] = []
  const walk = (nodes: PageTreeNode[], depth: number) => {
    for (const node of nodes) {
      const tag = node.pageId === undefined ? undefined : byId.get(node.pageId)
      rows.push({ key: tag?.tag_id ?? `name:${node.fullPath}`, depth, label: node.name, tag })
      walk(node.children, depth + 1)
    }
  }
  walk(
    buildPageTree(
      tags
        .map((tag) => ({ id: tag.tag_id, content: untitledOr(tag.name) }))
        .toSorted((a, b) => byName(a.content, b.content)),
      // A tag filter nests names folding ASCII case (`TAG_AND_NESTED_IDS_SQL`), and so does the tree.
      foldAsciiUppercase,
    ),
    0,
  )
  return rows
}

/** The tags whose name holds `query`: the tree when there is none to find, else a flat list. */
function shownRows(tags: readonly TagCacheRow[], query: string, sort: TagSort): TagRow[] {
  const tree = tagRows(tags)
  if (query === '' && sort === 'name') return tree
  const found = tree.flatMap((row) =>
    row.tag !== undefined && matchesSearchFolded(row.tag.name, query)
      ? [{ ...row, depth: 0, label: untitledOr(row.tag.name) }]
      : [],
  )
  if (sort === 'name') return found
  const uses = (row: TagRow): number => row.tag?.usage_count ?? 0
  return found.toSorted((a, b) => uses(b) - uses(a))
}

/** The backend's tag identity, `normalize_tag_name`: NFC, lowercase, NFC. */
const tagKey = (name: string): string => name.normalize('NFC').toLowerCase().normalize('NFC')

/** The virtualizer asks only for indices below its `count`, which is `rows.length`. */
function rowAt(rows: readonly TagRow[], index: number): TagRow {
  const row = rows[index]
  if (row === undefined) throw new Error(`TagList: no row at index ${index}`)
  return row
}

interface DeleteTarget {
  id: string
  name: string
  usage: number
}

interface TagListProps {
  /** Called when a tag name is clicked. */
  onTagClick?: (tagId: string, tagName: string) => void
}

export function TagList({ onTagClick }: TagListProps): React.ReactElement {
  const { t } = useTranslation()
  const [tags, setTags] = useState<TagCacheRow[]>([])
  const [loading, setLoading] = useState(false)
  // A settled load failure must be distinguishable from an empty
  // vault. Without this, `listAllTagsInSpace` rejecting left `loading=false`
  // and `tags=[]`, which rendered "No tags yet" over the failure.
  const [loadError, setLoadError] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null)
  const { tagColors, setColor, clearColor } = useTagColors()
  const [sort, setSort] = usePreference(PREFERENCES.tagSort)
  // The view stays mounted across a space switch, so the list must
  // follow the live space; a delete on another space's row deletes that tag.
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  // The text typed in one space finds nothing in the next, so it stays behind.
  const [typed, setTyped] = useState({ spaceId: currentSpaceId, text: '' })
  const fieldText = typed.spaceId === currentSpaceId ? typed.text : ''
  const loadSeqRef = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<HTMLInputElement>(null)

  // `#` is how a tag is written, never part of its name.
  const query = fieldText.trim().replace(/^#/, '')
  const rows = useMemo(() => shownRows(tags, query, sort), [tags, query, sort])
  const rowsRef = useFocusNear<HTMLUListElement>('li', (li) =>
    rows.some((row) => row.key === li.getAttribute('data-row-key')),
  )
  const namedTag = tags.find((tag) => tagKey(tag.name) === tagKey(query))
  const offersCreate = query !== '' && namedTag === undefined && !loading && !loadError
  // oxlint-disable-next-line react/incompatible-library -- The Compiler skips memoizing a component that calls this API, so nothing virtualizer-derived is cached inside this component. Its values reach only `ListItem`, a plain function component (not `memo`): `measureElement`, assigned once in the Virtualizer constructor, and a `style` rebuilt from `start` every render.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: estimateTagRowHeight,
    overscan: 5,
    getItemKey: (index) => rowAt(rows, index).key,
  })

  const loadTags = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setLoadError(false)
    try {
      // `list_all_tags_in_space` (the no-pagination IPC that returns every
      // tag in the active space) is required-active: with no active
      // space there are no tags to show, so short-circuit locally to an
      // empty list instead of dispatching (a Global scope is rejected by
      // the backend).
      if (currentSpaceId == null) {
        setTags([])
        setLoading(false)
        return
      }
      const resp = unwrap(await commands.listAllTagsInSpace(requireActiveScope(currentSpaceId)))
      if (seq !== loadSeqRef.current) return
      setTags(resp)
    } catch (error) {
      if (seq !== loadSeqRef.current) return
      logger.error('TagList', 'failed to load tags', undefined, error)
      setLoadError(true)
    }
    setLoading(false)
  }, [currentSpaceId])

  useEffect(() => {
    // `loadTags` shows its own failure inline; never rejects.
    void loadTags()
  }, [loadTags])

  // A sync or MCP write (an `invalidated` name change) can add, rename
  // or remove tags.
  useEffect(
    () =>
      subscribeToNameChanges((change) => {
        if (change.kind === 'invalidated') void loadTags()
      }),
    [loadTags],
  )

  const handleCreateTag = useCallback(async () => {
    const name = query
    if (name.length > 100) {
      notify.error(t('tags.nameTooLong'))
      return
    }
    setIsCreating(true)
    try {
      // Create the tag ATOMICALLY space-scoped in ONE command: pass the
      // active `spaceId` so the backend stamps `blocks.space_id` in the same
      // transaction as the `CreateBlock` op (mirroring the page-create path).
      // A separate best-effort `setProperty({ key: 'space' })` after
      // `createBlock` would, when it failed, leave the tag an ORPHAN
      // (`space_id = NULL`), which `listAllTagsInSpace` (WHERE `space_id = ?`)
      // hides, so the tag would vanish on the next visit to the Tags view; the
      // atomic create fails whole and surfaces via the catch below.
      const spaceId = useSpaceStore.getState().currentSpaceId
      // No active space means no space to create the tag in; refuse
      // through the catch below rather than create a space-less tag.
      if (spaceId == null) throw new Error('No active space; cannot create tag')
      const resp = await withoutStep(createBlock({ blockType: 'tag', content: name, spaceId }))
      const newTag: TagCacheRow = {
        tag_id: resp.id,
        name: resp.content ?? name,
        usage_count: 0,
        updated_at: new Date().toISOString(),
      }
      // The backend answers an existing name (a case variant too)
      // with that tag, which this list already shows.
      setTags((prev) => (prev.some((tag) => tag.tag_id === resp.id) ? prev : [newTag, ...prev]))
      // The name stays in the field, so the list shows the tag it made; the
      // *Create* row that held the focus is gone.
      fieldRef.current?.focus()
      // Update resolve cache so tag_ref nodes display the name, not ULID
      useResolveStore.getState().set(resp.id, name, false)
      // This view already publishes renames and deletes to the bus
      // (see `handleDeleteTag` / the rename handler below); the CREATE was
      // the one mutation it made silently, so a warm `#`-picker cache kept
      // missing a tag created here for the rest of the session.
      notifyTagAdded(resp.id, newTag.name, spaceId)
    } catch (error) {
      logger.error('TagList', 'failed to create tag', { name }, error)
      // Surface unique-constraint violations distinctly so
      // the user sees "already exists" instead of the generic toast.
      if (isConflict(error)) {
        notify.error(t('tags.duplicateName'))
      } else if (validationCode(error) === ValidationCode.TagNameWhitespace) {
        notify.error(t('tags.nameHasWhitespace'))
      } else {
        notify.error(t('tags.createFailed'))
      }
    }
    setIsCreating(false)
  }, [query, t])

  const handleRestoreTag = useCallback(
    async (tagId: string, spaceId: string | null) => {
      try {
        await withoutStep(commands.restoreBlocksByIds([tagId]).then(unwrap))
      } catch (error) {
        logger.error('TagList', 'failed to restore tag', { tagId }, error)
        notify.error(takenNameReason(error) ?? t('tags.restoreFailed'))
        return
      }
      void useResolveStore.getState().refreshDeleted(spaceId)
      // This list, if it still shows, and the `#` picker's.
      invalidateNameCaches()
      notify.success(t('tags.restored'))
    },
    [t],
  )

  const handleDeleteTag = useCallback(
    async ({ id: tagId, name, usage }: DeleteTarget) => {
      // Captured before the awaited delete, same as `handleCreateTag`'s
      // `spaceId` above: the space this view's tag list was loaded for, not
      // whatever happens to be active once the mutation settles.
      const spaceId = useSpaceStore.getState().currentSpaceId
      try {
        await withoutStep(commands.deleteBlock(tagId).then(unwrap))
      } catch (error) {
        logger.error('TagList', 'failed to delete tag', { tagId }, error)
        notify.error(t('tags.deleteFailed'))
        return
      }
      setTags((prev) => prev.filter((tag) => tag.tag_id !== tagId))
      useResolveStore.getState().markDeleted(spaceId, [tagId])
      // The `#` picker caches the tag list once per space and had
      // no delete signal at all; without this it keeps offering a deleted
      // tag for the rest of the session. With no active space: see "When
      // the caller has NO active space" in `src/lib/name-change-bus.ts`.
      if (spaceId != null) notifyTagRemoved(tagId, spaceId)
      const values = { name: `#${name}`, count: usage }
      const message = usage ? t('tags.deleted', values) : t('tags.deletedUnused', values)
      notify.undo(message, () => void handleRestoreTag(tagId, spaceId), { kind: 'success' })
    },
    [handleRestoreTag, t],
  )

  const handleConfirmDelete = useCallback(() => {
    if (deleteTarget) {
      // `handleDeleteTag` toasts its own failure; never rejects.
      void handleDeleteTag(deleteTarget)
      setDeleteTarget(null)
    }
  }, [deleteTarget, handleDeleteTag])

  const handleRenameTag = useCallback(
    async (newName: string) => {
      if (!renameTarget) return
      const trimmed = newName.trim()
      if (!trimmed) return
      const key = tagKey(trimmed)
      if (tags.some((tag) => tag.tag_id !== renameTarget.id && tagKey(tag.name) === key)) {
        notify.error(t('tags.duplicateName'))
        return
      }
      // Captured before the awaited `editBlock`, same rationale as
      // `handleDeleteTag`'s capture above.
      const spaceId = useSpaceStore.getState().currentSpaceId
      try {
        const renamed = await withoutStep(
          editBlock(renameTarget.id, trimmed, { replaceAll: true }).then(unwrap),
        )
        setTags((prev) =>
          prev.map((tag) => (tag.tag_id === renameTarget.id ? { ...tag, name: trimmed } : tag)),
        )
        // A tag opens as a page, so its tab label and recents entry
        // hold the name too.
        renamePage(renameTarget.id, trimmed, spaceId)
        // `renamePage` broadcasts a PAGE rename; the `#` picker's
        // cache needs the tag one. No active space: as in `handleDeleteTag`.
        if (spaceId != null) notifyTagRenamed(renameTarget.id, trimmed, spaceId)
        // A second op ref is the tag's page, renamed with it.
        if (renamed.op_refs.length > 1) {
          void renameTagPagePartner('tag', renameTarget.name, trimmed, spaceId)
        }
        notify.success(t('tags.renameSuccess'))
        void renameNested({ blockType: 'tag', from: renameTarget.name, to: trimmed, spaceId })
      } catch (error) {
        logger.warn(
          'TagList',
          'failed to rename tag',
          { tagId: renameTarget.id, newName: trimmed },
          error,
        )
        // Backend now emits a discriminated `conflict`
        // kind for unique-constraint violations. Surface the friendly
        // "already exists" message instead of "renameFailed: AppError".
        // A name another live tag of the space holds is refused
        // coded, which the list above can miss when it is stale.
        if (isConflict(error) || validationCode(error) === ValidationCode.DuplicatePageTitle) {
          notify.error(t('tags.duplicateName'))
        } else if (validationCode(error) === ValidationCode.TagNameWhitespace) {
          notify.error(t('tags.nameHasWhitespace'))
        } else if (validationCode(error) === ValidationCode.TagPageTitleTaken) {
          // The tag's page would move onto another page's title.
          notify.error(t('tags.pageTitleTaken'))
        } else {
          notify.error(isValidation(error) ? error : t('tags.renameFailed'))
        }
      }
    },
    [renameTarget, tags, t],
  )

  return (
    <div className="flex flex-1 flex-col space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const found = query === '' ? undefined : (namedTag ?? rows[0]?.tag)
          if (found !== undefined) onTagClick?.(found.tag_id, untitledOr(found.name))
          // `handleCreateTag` toasts its own failure; never rejects.
          else if (offersCreate && !isCreating) void handleCreateTag()
        }}
        className="flex items-center gap-2"
      >
        <SearchInput
          ref={fieldRef}
          searchIcon
          wrapperClassName="min-w-0 flex-1"
          value={fieldText}
          onChange={(e) => setTyped({ spaceId: currentSpaceId, text: e.target.value })}
          placeholder={t('tagList.fieldLabel')}
          aria-label={t('tagList.fieldLabel')}
        />
        <Select value={sort} onValueChange={(value) => setSort(value as TagSort)}>
          <SelectTrigger className="w-auto" aria-label={t('pageBrowser.sortLabel')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="name">{t('pageBrowser.sortAlphabetical')}</SelectItem>
            <SelectItem value="use">{t('tagList.sortMostUsed')}</SelectItem>
          </SelectContent>
        </Select>
      </form>

      {offersCreate && (
        <Button
          variant="outline"
          className="w-full justify-start"
          disabled={isCreating}
          data-testid="tag-create-row"
          // `handleCreateTag` toasts its own failure; never rejects.
          onClick={() => void handleCreateTag()}
        >
          <Plus />
          <span className="truncate">{t('pageHeader.createTag', { name: `#${query}` })}</span>
        </Button>
      )}

      <ListViewState
        loading={loading}
        items={tags}
        skeleton={<LoadingSkeleton count={3} height="h-10" loading />}
        error={loadError && t('tags.loadFailed')}
        onRetry={() => void loadTags()}
        empty={<EmptyState icon={Tag} message={t('tagList.empty')} />}
      >
        {() =>
          rows.length > 0 && (
            <ViewListScrollArea className={listCardVariants()} viewportRef={listRef}>
              <ul
                ref={rowsRef}
                className="relative w-full"
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const { tag, depth, label } = rowAt(rows, virtualRow.index)
                  const rowProps = {
                    ref: virtualizer.measureElement,
                    'data-index': virtualRow.index,
                    'data-row-key': rowAt(rows, virtualRow.index).key,
                    // The DOM holds only the window; these give assistive tech the whole list.
                    'aria-setsize': rows.length,
                    'aria-posinset': virtualRow.index + 1,
                    'aria-level': depth + 1,
                    className: 'absolute top-0 left-0 w-full',
                    style: { transform: `translateY(${virtualRow.start}px)` },
                  }
                  const indent = depth > 0 && (
                    <span aria-hidden className="shrink-0" style={{ width: `${depth * 16}px` }} />
                  )
                  if (tag === undefined) {
                    return (
                      <ListItem key={virtualRow.key} {...rowProps}>
                        {indent}
                        <Tag className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm text-muted-foreground">{label}</span>
                      </ListItem>
                    )
                  }
                  const color = tagColors[tag.tag_id]
                  const tagName = untitledOr(tag.name)
                  return (
                    <ListItem key={virtualRow.key} {...rowProps}>
                      {indent}
                      <Tag className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <button
                        type="button"
                        // Its `::after` is the row, all of which opens the tag but the ⋮ after it.
                        className="min-w-0 cursor-pointer rounded-sm border-none bg-transparent p-0 focus-ring-visible after:absolute after:inset-0"
                        onClick={() => onTagClick?.(tag.tag_id, tagName)}
                        data-testid={`tag-item-${tagName}`}
                        // The name sits inside the badge's TruncatedText, past what the lint can see.
                        aria-label={`${label} ${tag.usage_count}`}
                      >
                        <Badge tone="tag" className="max-w-full" style={tagColorStyle(color)}>
                          {/* Above the row's `::after`, or the hover that shows a cut name never reaches it. */}
                          <TruncatedText className="relative z-10">{label}</TruncatedText>
                          <span className="ml-1.5 shrink-0">{tag.usage_count}</span>
                        </Badge>
                      </button>
                      <div className="flex-1" />
                      <TagRowMenu
                        tagName={tagName}
                        color={color}
                        onSetColor={(value) => void setColor(tag.tag_id, value)}
                        onClearColor={() => void clearColor(tag.tag_id)}
                        onRename={() => setRenameTarget({ id: tag.tag_id, name: tagName })}
                        onDelete={() =>
                          setDeleteTarget({ id: tag.tag_id, name: tagName, usage: tag.usage_count })
                        }
                      />
                    </ListItem>
                  )
                })}
              </ul>
            </ViewListScrollArea>
          )
        }
      </ListViewState>

      {/* Rename dialog */}
      <RenameDialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null)
        }}
        currentName={renameTarget?.name ?? ''}
        title={t('tags.renameTitle')}
        description={t('tags.renameDescription')}
        placeholder={t('tags.renamePlaceholder')}
        ariaLabel={t('tagList.renameInputLabel')}
        isPath
        onConfirm={(newName) => void handleRenameTag(newName)}
      />

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        titleKey="tags.deleteTitle"
        descriptionKey={
          deleteTarget?.usage ? 'tags.deleteDescription' : 'tags.deleteDescriptionUnused'
        }
        confirmKey="tags.deleteConfirm"
        values={{ name: deleteTarget?.name ?? '', count: deleteTarget?.usage ?? 0 }}
        variant="destructive"
        onConfirm={handleConfirmDelete}
      />
    </div>
  )
}
