/**
 * PdfFindBar — the search field of the PDF reader. pdf.js finds and marks the matches
 * (`PDFFindController`); this asks it over the viewer's event bus and shows the count.
 */

import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { EventBus } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import type React from 'react'
import { type RefObject, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { getShortcutKeys, matchesShortcutBinding, toAriaKeyshortcuts } from '@/lib/keyboard-config'

interface MatchesCount {
  current: number
  total: number
}

export interface PdfFindBarProps {
  eventBusRef: RefObject<EventBus | null>
  inputRef: RefObject<HTMLInputElement | null>
  onClose: () => void
}

export function PdfFindBar({
  eventBusRef,
  inputRef,
  onClose,
}: PdfFindBarProps): React.ReactElement {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<MatchesCount>({ current: 0, total: 0 })

  /** `type` empty starts a search, once the typing pauses; `again` goes on with it. */
  const find = useCallback(
    (text: string, type: '' | 'again', findPrevious = false) =>
      eventBusRef.current?.dispatch('find', {
        type,
        query: text,
        findPrevious,
        highlightAll: true,
        caseSensitive: false,
        entireWord: false,
        matchDiacritics: false,
      }),
    [eventBusRef],
  )

  useEffect(() => {
    inputRef.current?.focus()
  }, [inputRef])

  useEffect(() => {
    const bus = eventBusRef.current
    if (!bus) return
    const onCount = (e: { matchesCount: MatchesCount }) => setMatches(e.matchesCount)
    // The first as pages are read, the second as the search moves to a match.
    bus.on('updatefindmatchescount', onCount)
    bus.on('updatefindcontrolstate', onCount)
    return () => {
      bus.off('updatefindmatchescount', onCount)
      bus.off('updatefindcontrolstate', onCount)
      bus.dispatch('findbarclose', {})
    }
  }, [eventBusRef])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const previous = matchesShortcutBinding(e, 'findInPagePrev')
      if (!previous && !matchesShortcutBinding(e, 'findInPageNext')) return
      e.preventDefault()
      // The page behind can have a search of its own open.
      e.stopPropagation()
      find(query, 'again', previous)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [find, query])

  const prevKeys = getShortcutKeys('findInPagePrev')
  const nextKeys = getShortcutKeys('findInPageNext')
  const none = matches.total === 0

  return (
    <search className="flex items-center gap-1.5 pb-2" data-testid="pdf-find-bar">
      <Input
        ref={inputRef}
        type="text"
        size="sm"
        className="flex-1"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          find(e.target.value, '')
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          find(query, 'again', e.shiftKey)
        }}
        placeholder={t('pdfViewer.find')}
        aria-label={t('pdfViewer.find')}
      />
      <output
        aria-live="polite"
        className="min-w-[4.5rem] text-center text-xs text-muted-foreground"
        data-testid="pdf-find-counter"
      >
        {none ? t('findInPage.counterEmpty') : t('findInPage.counter', { ...matches })}
      </output>
      <IconButton
        variant="ghost"
        size="icon-sm"
        disabled={none}
        ariaLabel={t('findInPage.previousMatch')}
        tooltip={t('findInPage.previousMatch')}
        shortcut={prevKeys}
        aria-keyshortcuts={toAriaKeyshortcuts(prevKeys)}
        onClick={() => find(query, 'again', true)}
      >
        <ChevronUp aria-hidden="true" />
      </IconButton>
      <IconButton
        variant="ghost"
        size="icon-sm"
        disabled={none}
        ariaLabel={t('findInPage.nextMatch')}
        tooltip={t('findInPage.nextMatch')}
        shortcut={nextKeys}
        aria-keyshortcuts={toAriaKeyshortcuts(nextKeys)}
        onClick={() => find(query, 'again')}
      >
        <ChevronDown aria-hidden="true" />
      </IconButton>
      <IconButton
        variant="ghost"
        size="icon-sm"
        ariaLabel={t('pdfViewer.closeFind')}
        tooltip={t('pdfViewer.closeFind')}
        shortcut="Esc"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </IconButton>
    </search>
  )
}
