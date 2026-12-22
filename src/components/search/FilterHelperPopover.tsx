/**
 * `Add filter` helper popover.
 *
 * Categorised picker for the structural filter types:
 *   - Tag — opens the shared `TagSearchList`.
 *   - Page path (include) — opens an inline text-entry form.
 *   - Page path (exclude) — same but produces a `not-path:` token.
 *   - State / Priority / Property — Select-based builder forms with an
 * Include/exclude toggle, producing
 *     `state`/`notState`, `priority`/`notPriority`, `prop`/`notProp`.
 *   - Due / Scheduled / Last edited — bucket-or-comparison date builder (no not-
 *     variant). The forms live under `./filter-forms/` and hand a fully
 *     built `FilterToken` (`span: [0, 0]`) back via `onAddFilter`.
 *
 * Single-popover-at-a-time pattern: clicking a category row swaps the
 * popover *content* in place rather than opening a nested popover.
 * Avoids Radix focus-trap issues.
 */

import { Filter } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { SearchDateFilterForm } from '@/components/search/filter-forms/SearchDateFilterForm'
import { SearchPriorityFilterForm } from '@/components/search/filter-forms/SearchPriorityFilterForm'
import { SearchPropertyFilterForm } from '@/components/search/filter-forms/SearchPropertyFilterForm'
import { SearchStateFilterForm } from '@/components/search/filter-forms/SearchStateFilterForm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import type { TagCacheRow } from '@/lib/bindings'
import type { FilterToken } from '@/lib/search-query'
import { cn } from '@/lib/utils'

/**
 * A path glob cannot contain a literal `"` (mirrors
 * SearchPropertyFilterForm's value rule). The serialiser quotes globs with
 * whitespace, but the DSL has no escape syntax for `"` inside the
 * quotes, so a glob carrying its own quote characters would not survive
 * the serialise → re-parse round-trip.
 */
function isPathGlobValid(glob: string): boolean {
  return !/"/.test(glob)
}

type Mode =
  | 'menu'
  | 'tag'
  | 'pathInclude'
  | 'pathExclude'
  | 'state'
  | 'priority'
  | 'due'
  | 'scheduled'
  | 'edited'
  | 'prop'

export interface FilterHelperPopoverProps {
  /** Add a tag filter to the AST (token form `tag:#name`). */
  onAddTag: (name: string) => void
  /** Add a `path:` glob filter (chip carries the raw glob). */
  onAddPathInclude: (glob: string) => void
  /** Add a `not-path:` glob filter. */
  onAddPathExclude: (glob: string) => void
  /**
   * Add a fully-built structural filter token
   * (state / priority / due / scheduled / edited / prop and their not- variants).
   * The builder forms construct the token with `span: [0, 0]` and the
   * popover closes after calling this.
   */
  onAddFilter: (token: FilterToken) => void
}

export function FilterHelperPopover({
  onAddTag,
  onAddPathInclude,
  onAddPathExclude,
  onAddFilter,
}: FilterHelperPopoverProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('menu')

  // Path mode state.
  const [pathInput, setPathInput] = useState('')
  const pathErrorId = useId()
  const trimmedPath = pathInput.trim()
  const pathValid = isPathGlobValid(trimmedPath)
  // Only surface the error once the field is non-empty (same pattern as
  // SearchPropertyFilterForm — don't yell at an empty form).
  const showPathError = trimmedPath !== '' && !pathValid

  function reset() {
    setMode('menu')
    setPathInput('')
  }

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) reset()
  }

  function handleTagSelect(tag: TagCacheRow) {
    onAddTag(tag.name)
    handleOpenChange(false)
  }

  function submitPathFilter() {
    // The serialiser wraps a glob containing whitespace in
    // `"..."` and the recogniser strips the quotes on parse, so values
    // like `Meeting Notes/*` round-trip. A literal `"` inside the glob
    // is rejected (mirrors SearchPropertyFilterForm's rule): the DSL has no
    // escape syntax, so a value like `My "Q" Notes/*` would serialise
    // to `path:"My "Q" Notes/*"` and fragment on re-parse.
    const v = pathInput.trim()
    if (!v || !isPathGlobValid(v)) return
    if (mode === 'pathInclude') onAddPathInclude(v)
    else if (mode === 'pathExclude') onAddPathExclude(v)
    handleOpenChange(false)
  }

  // The structural builder forms hand back a finished
  // token; route it to the parent and close the popover.
  function handleStructuralAdd(token: FilterToken) {
    onAddFilter(token)
    handleOpenChange(false)
  }
  const backToMenu = () => setMode('menu')

  return (
    <Popover open={open} onOpenChange={handleOpenChange} sheetTitle={t('search.addFilter')}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          type="button"
          data-testid="add-filter-button"
          aria-label={t('search.addFilter')}
          // Keeps the search input focused: its blur closes the history
          // dropdown above, which moves this button from under the pointer
          // before the click.
          onMouseDown={(e) => e.preventDefault()}
        >
          <Filter aria-hidden="true" />
          {t('search.addFilter')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn('w-72', mode === 'menu' && 'p-1')}
        aria-label={t('search.addFilter')}
      >
        {mode === 'menu' && (
          <div data-testid="filter-helper-menu">
            {/* Plain buttons in the popover's dialog, not role="menu": a menu
                promises arrow-key navigation (same model as AddFilterPopover). */}
            <PopoverMenuItem onClick={() => setMode('tag')}>
              <span className="font-medium">{t('search.filterCategory.tag')}</span>
              <span className="text-xs text-muted-foreground">tag:#name</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('pathInclude')}>
              <span className="font-medium">{t('search.filterCategory.pathInclude')}</span>
              <span className="text-xs text-muted-foreground">path:Journal/*</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('pathExclude')}>
              <span className="font-medium">{t('search.filterCategory.pathExclude')}</span>
              <span className="text-xs text-muted-foreground">not-path:Archive/**</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('state')}>
              <span className="font-medium">{t('search.filterCategory.state')}</span>
              <span className="text-xs text-muted-foreground">state:TODO</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('priority')}>
              <span className="font-medium">{t('search.filterCategory.priority')}</span>
              <span className="text-xs text-muted-foreground">priority:1</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('due')}>
              <span className="font-medium">{t('search.filterCategory.due')}</span>
              <span className="text-xs text-muted-foreground">due:today</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('scheduled')}>
              <span className="font-medium">{t('search.filterCategory.scheduled')}</span>
              <span className="text-xs text-muted-foreground">scheduled:next-week</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('edited')}>
              <span className="font-medium">{t('search.filterCategory.lastEdited')}</span>
              <span className="text-xs text-muted-foreground">edited:7d</span>
            </PopoverMenuItem>
            <PopoverMenuItem onClick={() => setMode('prop')}>
              <span className="font-medium">{t('search.filterCategory.prop')}</span>
              <span className="text-xs text-muted-foreground">prop:key=value</span>
            </PopoverMenuItem>
            <p className="mt-2 px-2 text-xs text-muted-foreground">
              {t('search.filterCategoryTip')}
            </p>
          </div>
        )}
        {mode === 'tag' && (
          <div data-testid="filter-helper-tag">
            <TagSearchList onSelect={handleTagSelect} />
            <div className="mt-2 flex justify-end">
              <Button type="button" variant="outline" size="sm" onClick={() => setMode('menu')}>
                {t('search.filterHelper.back')}
              </Button>
            </div>
          </div>
        )}
        {(mode === 'pathInclude' || mode === 'pathExclude') && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              submitPathFilter()
            }}
            data-testid="path-filter-input"
          >
            <label htmlFor="filter-path-input" className="text-sm font-medium">
              {mode === 'pathInclude'
                ? t('search.filterCategory.pathInclude')
                : t('search.filterCategory.pathExclude')}
            </label>
            <Input
              id="filter-path-input"
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={t('search.filterHelper.pathPlaceholder')}
              className="mt-2"
              aria-invalid={showPathError || undefined}
              aria-errormessage={showPathError ? pathErrorId : undefined}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- this path input renders only after the user switches into pathInclude/pathExclude mode inside the open filter popover; focusing it lets them type the path immediately without an extra click/tab
              autoFocus
            />
            {showPathError ? (
              <p id={pathErrorId} role="alert" className="mt-1 text-xs text-destructive">
                {t('search.filterHelper.pathValueInvalid')}
              </p>
            ) : null}
            <div className="mt-2 flex gap-2 justify-end">
              <Button type="button" variant="outline" size="sm" onClick={() => setMode('menu')}>
                {t('search.filterHelper.back')}
              </Button>
              <Button type="submit" size="sm" disabled={!trimmedPath || !pathValid}>
                {t('search.filterHelper.add')}
              </Button>
            </div>
          </form>
        )}
        {mode === 'state' && (
          <SearchStateFilterForm onAddFilter={handleStructuralAdd} onBack={backToMenu} />
        )}
        {mode === 'priority' && (
          <SearchPriorityFilterForm onAddFilter={handleStructuralAdd} onBack={backToMenu} />
        )}
        {(mode === 'due' || mode === 'scheduled' || mode === 'edited') && (
          <SearchDateFilterForm kind={mode} onAddFilter={handleStructuralAdd} onBack={backToMenu} />
        )}
        {mode === 'prop' && (
          <SearchPropertyFilterForm onAddFilter={handleStructuralAdd} onBack={backToMenu} />
        )}
      </PopoverContent>
    </Popover>
  )
}
