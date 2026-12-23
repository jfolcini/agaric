import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

import { t } from '@/lib/i18n'

/** Open the date editor of `control`, a `DateField`, type `text` and press Enter. */
export async function typeDate(user: UserEvent, control: HTMLElement, text: string): Promise<void> {
  await user.click(control)
  const field = await screen.findByRole('textbox', { name: t('dateChip.inputLabel') })
  await user.type(field, `${text}{Enter}`)
}
