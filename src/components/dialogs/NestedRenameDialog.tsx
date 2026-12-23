/**
 * NestedRenameDialog — asks whether the pages under a renamed page, or the tags
 * under a renamed tag, are renamed too, and shows what each would be called.
 * Dismissing it leaves them as they are.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { useNestedRenameQuestion } from '@/lib/nested-rename'

const SHOWN = 5

function NameLines({ lines }: { lines: { id: string; text: string }[] }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <ul className="space-y-1 text-sm wrap-anywhere">
      {lines.slice(0, SHOWN).map(({ id, text }) => (
        <li key={id}>{text}</li>
      ))}
      {lines.length > SHOWN && (
        <li className="text-muted-foreground">
          {t('nestedRename.more', { count: lines.length - SHOWN })}
        </li>
      )}
    </ul>
  )
}

export function NestedRenameDialog(): React.ReactElement {
  const { t } = useTranslation()
  const question = useNestedRenameQuestion()
  // The sheet slides out with its question still on it.
  const [asked, setAsked] = useState(question)
  if (question !== null && question !== asked) setAsked(question)
  const { kind = 'pages', renames = [], taken = [], spaced = [] } = question ?? asked ?? {}
  return (
    <ConfirmDialog
      open={question !== null}
      // Closing says no, unless the button answered first: the first answer counts.
      onOpenChange={() => question?.answer(false)}
      titleKey={`nestedRename.${kind}Title`}
      confirmKey={`nestedRename.${kind}Confirm`}
      cancelKey={`nestedRename.${kind}Keep`}
      values={{ count: renames.length }}
      onConfirm={() => question?.answer(true)}
      keepsEditor
      // It can open just after a click into the notes, where the next key would press a button.
      focusContent
      contentTestId="nested-rename-dialog"
    >
      <NameLines
        lines={renames.map(({ id, from, to }) => ({
          id,
          text: t('nestedRename.line', { from, to }),
        }))}
      />
      {taken.length + spaced.length > 0 && (
        <NameLines
          lines={[
            ...taken.map(({ id, from, to }) => ({
              id,
              text: t('nestedRename.keeps', { from, to }),
            })),
            ...spaced.map(({ id, from }) => ({
              id,
              text: t('nestedRename.keepsSpaced', { from }),
            })),
          ]}
        />
      )}
    </ConfirmDialog>
  )
}
