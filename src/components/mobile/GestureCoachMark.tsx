/**
 * GestureCoachMark — the two touch gestures nothing on screen shows (swipe a
 * line, hold a line), told once. `useWelcomeGate` mounts it, on a phone or a
 * tablet with no keyboard, once the first line has been written. It opens when
 * the caret has left the line for nothing else: over the search or a menu tapped
 * from the line it would take the keyboard, or the tap.
 */

import { Hand, Pointer } from 'lucide-react'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { markGestureCoachMarkSeen } from '@/lib/gesture-coachmark'
import { isEditableTarget } from '@/lib/keyboard-config/match'
import { isOverlayOpen } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

const GESTURES = [
  { icon: Hand, titleKey: 'gestures.swipe.title', descKey: 'gestures.swipe.desc' },
  { icon: Pointer, titleKey: 'gestures.longPress.title', descKey: 'gestures.longPress.desc' },
]

/** Nothing announces that the last overlay closed, so the wait looks this often. */
const LOOK_AGAIN_MS = 500

export function GestureCoachMark(): React.ReactElement {
  const { t } = useTranslation()
  const { Root, Content, Header, Title, Footer } = useDialogOrSheet('dialog')
  const writing = useBlockStore((state) => state.focusedBlockId !== null)
  const [stage, setStage] = useState<'waiting' | 'open' | 'over'>('waiting')

  useEffect(() => {
    if (writing || stage !== 'waiting') return
    // What a menu opens comes only once the menu has gone, so one look can fall between the two.
    let wasFree = false
    const timer = setInterval(() => {
      const busy =
        isOverlayOpen() ||
        // Open, though its sheet, loaded on first use, may be yet to come.
        useSearchSheetStore.getState().open ||
        isEditableTarget(document.activeElement) ||
        // A line held or dragged.
        document.querySelector('.sortable-block-overlay') !== null
      if (!busy && wasFree) setStage('open')
      wasFree = !busy
    }, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [writing, stage])

  const handleDismiss = () => {
    setStage('over')
    markGestureCoachMarkSeen()
  }

  return (
    <Root open={stage === 'open'} onOpenChange={handleDismiss}>
      <Content data-testid="gesture-coachmark" aria-describedby={undefined}>
        <Header>
          <Title>{t('gestures.coachmark.title')}</Title>
        </Header>
        {/*
          oxlint-disable-next-line jsx-a11y/no-redundant-roles -- explicit
          role="list" is required because Safari + VoiceOver strip the
          implicit list role from a <ul> with `list-style: none`
          (Tailwind `list-none`).
        */}
        <ul role="list" className="grid list-none gap-4 py-2 pl-0">
          {GESTURES.map((entry) => (
            <li key={entry.titleKey} className="flex items-start gap-3">
              <entry.icon
                className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium">{t(entry.titleKey)}</p>
                <p className="text-sm text-muted-foreground">{t(entry.descKey)}</p>
              </div>
            </li>
          ))}
        </ul>
        <Footer>
          <Button onClick={handleDismiss}>{t('gestures.coachmark.dismiss')}</Button>
        </Footer>
      </Content>
    </Root>
  )
}
