/**
 * RepeatCancelDialog — asks what cancelling a repeating task means for the rest
 * of its series. Dismissing it leaves the task as it was.
 */

import type React from 'react'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { type RepeatCancel, useRepeatCancelQuestion } from '@/lib/repeat-cancel'

export function RepeatCancelDialog(): React.ReactElement {
  const question = useRepeatCancelQuestion()
  const answer = (given: RepeatCancel | null) => question?.answer(given)
  return (
    <ConfirmDialog
      open={question !== null}
      // Closing dismisses, unless a button answered first: the first answer counts.
      onOpenChange={() => answer(null)}
      titleKey="repeat.cancelTitle"
      descriptionKey="repeat.cancelDescription"
      cancelKey="repeat.cancelKeep"
      alternate={{
        labelKey: 'repeat.cancelEndSeries',
        onSelect: () => answer('end_series'),
      }}
      confirmKey="repeat.cancelSkip"
      onConfirm={() => answer('skip_occurrence')}
      keepsEditor
      // A typed `[-] ` asks mid-sentence, where the next space would press a focused button.
      focusContent
      contentTestId="repeat-cancel-dialog"
    />
  )
}
