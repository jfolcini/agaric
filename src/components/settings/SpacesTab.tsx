/**
 * SpacesTab — Settings › Spaces: one row per space (rename, delete, accent
 * colour), and the create form.
 *
 * SettingsView mounts a tab only while it is active, so each visit probes
 * every space's emptiness afresh.
 *
 * `useSpaceStore.refreshAvailableSpaces()` is the single refresh seam after
 * every mutation, so the SpaceSwitcher re-renders within a tick.
 */

import { Plus } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SpaceRowEditor } from '@/components/settings/SpacesTab/SpaceRowEditor'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { Input } from '@/components/ui/input'
import { useFocusNear } from '@/hooks/useFocusNear'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { listBlocksLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { accentTokenSwatches } from '@/lib/tag-colors'
import { DEFAULT_ACCENT_TOKEN, useSpaceStore } from '@/stores/space'
import { withoutStep } from '@/stores/undo'

const LOG_MODULE = 'components/settings/SpacesTab'

interface CreateSpaceFormProps {
  onCreated: () => Promise<void> | void
}

/**
 * Inline "create new space" form. Submits via the `createSpace` IPC; on
 * success the form resets, closes, and the parent refreshes
 * `availableSpaces`.
 */
function CreateSpaceForm({ onCreated }: CreateSpaceFormProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [accent, setAccent] = useState<string>()
  const [submitting, setSubmitting] = useState(false)
  const availableSpaces = useSpaceStore((s) => s.availableSpaces)
  const inputRef = useRef<HTMLInputElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open) inputRef.current?.focus()
    else if (wasOpen.current) openerRef.current?.focus()
    wasOpen.current = open
  }, [open])

  /** Opens on the first colour no space has, so a new space looks different from the start. */
  const openForm = () => {
    const taken = new Set(availableSpaces.map((s) => s.accent_color || DEFAULT_ACCENT_TOKEN))
    setAccent(accentTokenSwatches(t).find(({ value }) => !taken.has(value))?.value)
    setOpen(true)
  }

  const handleSubmit = useCallback(async () => {
    const trimmed = name.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    try {
      await withoutStep(commands.createSpace(trimmed, accent ?? null).then(unwrap))
      setName('')
      setAccent(undefined)
      setOpen(false)
      await onCreated()
    } catch (err) {
      logger.error(LOG_MODULE, 'create space failed', { name: trimmed }, err)
      notify.error(t('space.createSpaceFailed'))
    } finally {
      setSubmitting(false)
    }
  }, [name, accent, submitting, onCreated, t])

  if (!open) {
    return (
      <Button
        ref={openerRef}
        type="button"
        variant="default"
        onClick={openForm}
        aria-label={t('space.createSpaceLabel')}
      >
        <Plus className="h-4 w-4" />
        {t('space.createSpaceLabel')}
      </Button>
    )
  }

  return (
    <div className="flex w-full flex-col gap-2">
      <Input
        ref={inputRef}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={t('space.newSpacePlaceholder')}
        aria-label={t('space.newSpacePlaceholder')}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void handleSubmit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setOpen(false)
            setName('')
            setAccent(undefined)
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{t('space.accentColorLabel')}:</span>
        <ColorSwatchPicker
          aria-label={t('space.accentColorLabel')}
          swatches={accentTokenSwatches(t)}
          value={accent}
          onValueChange={setAccent}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setOpen(false)
            setName('')
            setAccent(undefined)
          }}
          disabled={submitting}
        >
          {t('space.cancelLabel')}
        </Button>
        <Button
          type="button"
          variant="default"
          size="sm"
          onClick={() => void handleSubmit()}
          disabled={submitting || !name.trim()}
        >
          {t('space.createSpaceCta')}
        </Button>
      </div>
    </div>
  )
}

export function SpacesTab(): React.ReactElement {
  const { t } = useTranslation()
  const listRef = useFocusNear<HTMLDivElement>('[data-slot="space-manage-row"]')
  const availableSpaces = useSpaceStore((s) => s.availableSpaces)
  const refreshAvailableSpaces = useSpaceStore((s) => s.refreshAvailableSpaces)

  // The per-space emptiness probe is owned here so each IPC fires once
  // per unique `space.id` per visit, not once per row mount.
  //
  // Cache contract:
  //  - missing key   = not yet fetched (or last fetch errored)
  //  - present value = resolved successful fetch result
  //
  // Errors deliberately do *not* poison the cache: the key is removed
  // from the in-flight set so the next `availableSpaces` change retries
  // it. A revisit is a fresh mount and probes every space anyway.
  const [emptinessBySpace, setEmptinessBySpace] = useState<Record<string, boolean>>({})
  const emptinessFetchedRef = useRef<Set<string>>(new Set())

  // `mountedRef` prevents post-unmount setState on the async
  // probes. A result is dropped only on unmount: a space list change
  // mid-flight must not drop it, or the id stays marked fetched and its
  // row never gets a value. The `listBlocks` emptiness probe is
  // per-space because no batched `list_blocks` shape exists yet.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    for (const space of availableSpaces) {
      const id = space.id
      if (!emptinessFetchedRef.current.has(id)) {
        emptinessFetchedRef.current.add(id)
        void (async () => {
          try {
            const result = unwrap(
              await commands.listBlocks(
                {
                  parentId: null,
                  blockType: 'page',
                  tagId: null,
                  date: null,
                  dateRange: null,
                  source: null,
                  excludeTodoStates: null,
                  cursor: null,
                  limit: listBlocksLimit(1),
                },
                requireActiveScope(id),
              ),
            )
            if (!mountedRef.current) return
            // Spaces are themselves page blocks, but a space block carries
            // no `space` property (it *is* the space), so it never appears
            // in its own scoped listing: `items.length === 0` is emptiness.
            setEmptinessBySpace((prev) => ({ ...prev, [id]: result.items.length === 0 }))
          } catch (err) {
            // Delete stays disabled until a probe succeeds.
            emptinessFetchedRef.current.delete(id)
            logger.warn(LOG_MODULE, 'failed to probe space emptiness', { spaceId: id }, err)
          }
        })()
      }
    }
  }, [availableSpaces])

  return (
    <Card>
      <CardContent className="space-y-6">
        <p className="text-sm text-muted-foreground">{t('settings.spaces.description')}</p>
        <div>
          <div ref={listRef} data-slot="space-manage-list">
            {availableSpaces.map((space) => (
              <SpaceRowEditor
                key={space.id}
                space={space}
                isLastSpace={availableSpaces.length === 1}
                onRefresh={refreshAvailableSpaces}
                emptiness={emptinessBySpace[space.id] ?? null}
              />
            ))}
          </div>
          <div className="flex justify-end pt-2">
            <CreateSpaceForm onCreated={refreshAvailableSpaces} />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
