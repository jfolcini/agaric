/**
 * SearchHeader — input form + activity indicators for SearchPanel.
 *
 * Extracted from `SearchPanel.tsx` to keep the
 * orchestrator under 450 LOC. Owns only the `ViewHeader`-hosted form:
 * the `SearchInput`, submit button, and typing/searching indicators.
 *
 * Debouncing logic stays in the parent; this component is a pure view.
 * The `ref` is forwarded to the underlying `SearchInput` so the parent
 * can register it with `useRegisterPrimaryFocus` and focus it on open.
 */

import { HelpCircle } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ViewHeader } from '@/components/layout/ViewHeader'
import { Button } from '@/components/ui/button'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { FieldError } from '@/components/ui/field-error'
import { IconButton } from '@/components/ui/icon-button'
import { SearchInput } from '@/components/ui/search-input'
import { Spinner } from '@/components/ui/spinner'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { cn } from '@/lib/utils'

export interface SearchHeaderProps {
  inputRef: React.Ref<HTMLInputElement>
  query: string
  onInputChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  onSubmit: (e: React.SubmitEvent<HTMLFormElement>) => void
  searchLoading: boolean
  typing: boolean
  /** onKeyDown handler that consumes `↑`/`↓` for history recall. */
  onInputKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void
  /** toggle row rendered next to the input. */
  toggleRow?: React.ReactNode
  /** Add filter, at the end of the hint's line; on a phone it is in the Filters sheet. */
  addFilter?: React.ReactNode
  /** history dropdown rendered beneath the input. */
  historyDropdown?: React.ReactNode
  /** visible inline error (e.g. invalid regex pattern). */
  inlineError?: string | null
  /** controls the input's `aria-invalid` attribute. */
  invalid?: boolean
  /** focus / blur tracking for the history dropdown. */
  onInputFocus?: () => void
  onInputBlur?: () => void
  /** ARIA combobox-with-listbox attrs applied
   *  to the input (role / aria-expanded / aria-controls /
   *  aria-activedescendant / aria-autocomplete / aria-haspopup).
   *  Computed by the orchestrator from autocomplete-popover state. */
  comboboxAttrs?: React.AriaAttributes & { role?: 'combobox' }
  /** open the search help dialog (the `?` toolbar button). */
  onHelpClick?: () => void
  /** When true, the input free-text is matched as a
   *  regular expression. Renders a regex-specific placeholder, a
   *  monospace input, and an sr-only hint wired via `aria-describedby`. */
  regexMode?: boolean
  /**
   * A touch phone's header is one row: the field gives way, the keyboard's Enter
   * is the submit button, and what a line of text said is left to a screen reader.
   */
  onPhone?: boolean
}

export function SearchHeader({
  inputRef,
  query,
  onInputChange,
  onSubmit,
  searchLoading,
  typing,
  onInputKeyDown,
  toggleRow,
  addFilter,
  historyDropdown,
  inlineError,
  invalid,
  onInputFocus,
  onInputBlur,
  comboboxAttrs,
  onHelpClick,
  regexMode,
  onPhone = false,
}: SearchHeaderProps): React.ReactElement {
  const { t } = useTranslation()
  const keyboardHints = useKeyboardHints()
  return (
    <ViewHeader>
      <div className={cn('mx-auto max-w-list', !onPhone && 'space-y-2')}>
        <FeaturePageHeader title={t('sidebar.search')} className="mb-4 md:mt-3" />
        <form
          onSubmit={onSubmit}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a <search> wrapper is a landmark only from WebKit 17 (Safari 17, WebKitGTK 2.42); older macOS and Linux webviews would drop it
          role="search"
          className="search-panel-header flex flex-wrap items-center gap-2"
          // Stays pinned on a phone while the results scroll (App.tsx's outlet).
          data-sticky-search=""
        >
          <SearchInput
            ref={inputRef}
            value={query}
            onChange={onInputChange}
            onKeyDown={onInputKeyDown}
            onFocus={onInputFocus}
            onBlur={onInputBlur}
            placeholder={
              regexMode ? t('search.searchPlaceholderRegex') : t('search.searchPlaceholder')
            }
            aria-label={t('search.searchLabel')}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={[
              invalid && inlineError && 'search-inline-error',
              'search-filter-hint',
              regexMode && 'search-regex-hint',
            ]
              .filter(Boolean)
              .join(' ')}
            className={regexMode ? 'font-mono' : undefined}
            loading={onPhone && searchLoading}
            // In a narrow window the input takes the first row and the toggles,
            // submit and help share the second, instead of a row each.
            wrapperClassName={onPhone ? 'min-w-0 flex-1' : 'max-sm:w-full sm:min-w-40 sm:flex-1'}
            {...comboboxAttrs}
          />
          {regexMode ? (
            <span id="search-regex-hint" className="sr-only">
              {t('search.regexModeHint')}
            </span>
          ) : null}
          {toggleRow}
          {!onPhone && (
            <Button type="submit" variant="outline" disabled={!query.trim()}>
              {t('search.searchButton')}
            </Button>
          )}
          {onHelpClick ? (
            <IconButton
              type="button"
              variant="ghost"
              onClick={onHelpClick}
              ariaLabel={t('search.helpButtonLabel')}
              tooltip={t('search.helpButtonLabel')}
              data-testid="search-help-button"
            >
              <HelpCircle aria-hidden="true" />
            </IconButton>
          ) : null}
        </form>
        <div className={onPhone ? undefined : 'flex items-center justify-between gap-3'}>
          <p
            id="search-filter-hint"
            className={onPhone || query !== '' ? 'sr-only' : 'text-xs text-muted-foreground'}
          >
            {t('search.filterSyntaxIntro')}
            {keyboardHints && ` ${t('search.filterHelpKey')}`}
          </p>
          {/* In the hint's place: in the row above, it would take its width from the
              field and move the controls as you type. */}
          {!onPhone && query !== '' && (
            <div className="text-xs text-muted-foreground">
              {searchLoading ? (
                <span className="flex items-center gap-1.5" data-testid="search-fetching-indicator">
                  <Spinner size="sm" /> {t('search.searching')}
                </span>
              ) : typing ? (
                <span data-testid="search-typing-indicator">{t('search.typing')}</span>
              ) : null}
            </div>
          )}
          {addFilter}
        </div>
        {inlineError ? (
          <FieldError id="search-inline-error" data-testid="search-inline-error">
            {inlineError}
          </FieldError>
        ) : null}
        {historyDropdown}
      </div>
    </ViewHeader>
  )
}
