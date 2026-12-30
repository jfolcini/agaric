import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field-error'
import { FilterPill } from '@/components/ui/filter-pill'
import { Input } from '@/components/ui/input'
import type { AliasRefusal } from '@/hooks/usePageAliases'

export interface PageAliasSectionProps {
  aliases: string[]
  editingAliases: boolean
  aliasInput: string
  aliasRefusal?: AliasRefusal | null
  onAliasInputChange: (value: string) => void
  onAddAlias: () => void
  onRemoveAlias: (alias: string) => void
  onStartEditing: () => void
  /** Adds what is typed first. */
  onStopEditing: () => void
  onCancelEditing: () => void
}

export function PageAliasSection({
  aliases,
  editingAliases,
  aliasInput,
  aliasRefusal = null,
  onAliasInputChange,
  onAddAlias,
  onRemoveAlias,
  onStartEditing,
  onStopEditing,
  onCancelEditing,
}: PageAliasSectionProps) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const refusalId = useId()

  // It mounts only when the user asks to add an alias, and the kebab row or
  // Edit button that asked is gone by then. Focused in an effect, not with
  // `autoFocus`: on a phone the kebab is a modal sheet whose focus trap still
  // holds during the commit that mounts this input, and takes the focus back.
  useEffect(() => {
    if (editingAliases) inputRef.current?.focus()
  }, [editingAliases])

  if (aliases.length === 0 && !editingAliases) return null

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {aliases.length > 0 && (
        <span className="text-sm font-medium text-muted-foreground">{t('pageHeader.aliases')}</span>
      )}
      {aliases.map((alias) =>
        editingAliases ? (
          <FilterPill
            key={alias}
            tone="property"
            label={alias}
            onRemove={() => onRemoveAlias(alias)}
            onFocusLost={() => inputRef.current?.focus()}
            removeAriaLabel={t('pageHeader.removeAlias', { alias })}
          />
        ) : (
          <Badge key={alias} tone="property">
            {alias}
          </Badge>
        ),
      )}
      {editingAliases ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            onAddAlias()
          }}
        >
          <Input
            ref={inputRef}
            type="text"
            size="sm"
            className="w-24 sm:w-32 coarse:w-full"
            placeholder={t('pageHeader.newAliasPlaceholder')}
            value={aliasInput}
            onChange={(e) => onAliasInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) onCancelEditing()
            }}
            aria-label={t('pageHeader.newAliasInput')}
            aria-invalid={aliasRefusal !== null || undefined}
            aria-describedby={aliasRefusal === null ? undefined : refusalId}
          />
          <Button type="submit" variant="ghost" size="xs">
            {t('pageHeader.add')}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={onStopEditing}>
            {t('pageHeader.done')}
          </Button>
        </form>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          className="gap-1 text-muted-foreground"
          onClick={onStartEditing}
        >
          {t('pageHeader.edit')}
        </Button>
      )}
      {editingAliases && aliasRefusal !== null && (
        <FieldError id={refusalId} className="basis-full">
          {aliasRefusal === 'title' ? t('pageHeader.aliasIsTitle') : t('pageHeader.aliasRepeated')}
        </FieldError>
      )}
    </div>
  )
}
