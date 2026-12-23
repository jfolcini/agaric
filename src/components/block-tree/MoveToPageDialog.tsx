/**
 * MoveToPageDialog — where *Move to page…* asks which page the blocks go to: the
 * pages visited last, or what the `[[` picker finds for the typed text.
 *
 * It carries `data-editor-portal`, so the block being edited stays open under it
 * and has the caret back when the window is dismissed.
 */

import { Clock, Plus } from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { getActiveEditor } from '@/editor/active-editor'
import type { PickerItem } from '@/editor/SuggestionList'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { focusIsFree, useFocusOnClose } from '@/hooks/useFocusOnClose'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { untitledOr } from '@/lib/block-title'
import { displayPageTitle } from '@/lib/date-utils'
import { selectRecentPagesForSpace, useRecentPagesStore } from '@/stores/recent-pages'
import { useSpaceStore } from '@/stores/space'

const SEARCH_DEBOUNCE_MS = 300

/** The page picked: one there is, or one to make by this title. */
export type PagePick = { id: string; title: string } | { create: string }

/** What the window asks with, while it is open. */
export interface MoveToPageRequest {
  /** Pages the blocks cannot go to: the one they are on, and themselves. */
  excludedIds: readonly string[]
  searchPages: (query: string) => Promise<PickerItem[]>
  onPick: (pick: PagePick, leaveLink: boolean) => void
  onClose: () => void
}

function recentPages(): PickerItem[] {
  return selectRecentPagesForSpace(
    useRecentPagesStore.getState(),
    useSpaceStore.getState().currentSpaceId,
  ).map(({ pageId, title }) => ({
    id: pageId,
    label: displayPageTitle(untitledOr(title)),
    title,
    icon: Clock,
  }))
}

export function MoveToPageDialog({
  open,
  excludedIds,
  searchPages,
  onPick,
  onClose,
}: MoveToPageRequest & { open: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const { Root, Content, Header, Title, Description } = useDialogOrSheet('dialog')
  const returnFocus = useReturnFocus(open)
  const checkboxId = useId()
  const [typed, setTyped] = useState('')
  const offered = (query: string, items: PickerItem[]) => ({
    query,
    items: items.filter((item) => !excludedIds.includes(item.id)),
  })
  // The rows on screen and the text they answer.
  const [{ query: answered, items }, setFound] = useState(() => offered('', recentPages()))
  const [highlighted, setHighlighted] = useState(items[0]?.id ?? '')
  const [leaveLink, setLeaveLink] = useState(false)
  const query = typed.trim()
  const latestQuery = useRef('')

  useFocusOnClose(open, () => {
    returnFocus()
    // The block menu's row that opened the window is gone, the editor under it is not.
    if (focusIsFree()) getActiveEditor()?.commands.focus()
  })

  const show = (wanted: string, answer: PickerItem[]) => {
    const next = offered(wanted, answer)
    setFound(next)
    // Left to itself, `Command` keeps the row highlighted before, or none once it is gone.
    setHighlighted(next.items[0]?.id ?? '')
  }

  const search = useDebouncedCallback((wanted: string) => {
    void searchPages(wanted).then((answer) => {
      if (latestQuery.current === wanted) show(wanted, answer)
    })
  }, SEARCH_DEBOUNCE_MS)

  const handleType = (value: string) => {
    setTyped(value)
    const wanted = value.trim()
    latestQuery.current = wanted
    if (wanted === '') {
      search.cancel()
      show('', recentPages())
    } else {
      search.schedule(wanted)
    }
  }

  const pick = (item: PickerItem) => {
    // Rows of an older text: Enter typed ahead of the search is not a choice of one.
    if (answered !== query) return
    onPick(
      item.isCreate ? { create: query } : { id: item.id, title: item.title ?? item.label },
      leaveLink,
    )
  }

  const rowText = (item: PickerItem) => {
    if (item.isCreate) return t('moveToPage.createPage', { name: query })
    // An alias row's label names the alias too, which the note beside it says.
    return item.isAlias ? displayPageTitle(untitledOr(item.title ?? '')) : item.label
  }

  return (
    <Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Content data-editor-portal="">
        <Header>
          <Title>{t('moveToPage.title')}</Title>
          <Description className="sr-only">{t('moveToPage.description')}</Description>
        </Header>
        <Command
          shouldFilter={false}
          value={highlighted}
          onValueChange={setHighlighted}
          label={t('moveToPage.title')}
          className="h-auto border border-input"
        >
          <CommandInput
            value={typed}
            onValueChange={handleType}
            placeholder={t('moveToPage.searchPlaceholder')}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the window exists to take a page's name
            autoFocus
          />
          {/* One height for any number of rows, or the field moves under the typing. */}
          <div className="h-[min(18rem,35dvh)]">
            <CommandList className="max-h-full" label={t('moveToPage.title')}>
              {items.length > 0 && (
                <CommandGroup heading={answered === '' ? t('moveToPage.recentPages') : undefined}>
                  {items.map((item) => {
                    const Icon = item.isCreate ? Plus : item.icon
                    const note = item.aliasText
                      ? t('newPageDialog.aliasOf', { alias: item.aliasText })
                      : item.breadcrumb
                    return (
                      <CommandItem
                        key={item.id}
                        value={item.id}
                        onSelect={() => pick(item)}
                        className="gap-2"
                      >
                        {Icon && <Icon className="size-3.5 shrink-0 text-muted-foreground" />}
                        <span className="min-w-0 flex-1 truncate">{rowText(item)}</span>
                        {note && (
                          <span className="max-w-1/2 truncate text-xs text-muted-foreground">
                            {note}
                          </span>
                        )}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )}
            </CommandList>
            {/* Beside the list: a listbox may hold only options. */}
            {answered !== '' && items.length === 0 && (
              <EmptyState compact headingLevel="p" message={t('moveToPage.noMatch')} />
            )}
          </div>
        </Command>
        <div className="flex items-center gap-2">
          <Checkbox
            id={checkboxId}
            checked={leaveLink}
            onCheckedChange={(checked) => setLeaveLink(checked === true)}
          />
          <Label htmlFor={checkboxId}>{t('moveToPage.leaveLink')}</Label>
        </div>
      </Content>
    </Root>
  )
}
