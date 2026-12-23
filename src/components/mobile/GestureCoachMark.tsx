/**
 * GestureCoachMark — the two touch gestures nothing on screen shows (swipe a
 * line, hold a line), told once. `useWelcomeGate` mounts it, on a phone or a
 * tablet with no keyboard, once the first line has been written; it opens when
 * the caret leaves the line, so it never takes the keyboard from someone typing.
 */

import { Hand, Pointer } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { markGestureCoachMarkSeen } from '@/lib/gesture-coachmark'
import { useBlockStore } from '@/stores/blocks'

const GESTURES = [
  { icon: Hand, titleKey: 'gestures.swipe.title', descKey: 'gestures.swipe.desc' },
  { icon: Pointer, titleKey: 'gestures.longPress.title', descKey: 'gestures.longPress.desc' },
]

export function GestureCoachMark(): React.ReactElement {
  const { t } = useTranslation()
  const { Root, Content, Header, Title, Footer } = useDialogOrSheet('dialog')
  const writing = useBlockStore((state) => state.focusedBlockId !== null)
  const [dismissed, setDismissed] = useState(false)

  const handleDismiss = () => {
    setDismissed(true)
    markGestureCoachMarkSeen()
  }

  return (
    <Root open={!writing && !dismissed} onOpenChange={handleDismiss}>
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
