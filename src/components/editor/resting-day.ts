/**
 * The day whose date chips a block leaves out while it is not being edited:
 * today, on today's journal page, where the heading says it (#7590). The
 * block shows them while it is edited or a keyboard is in its controls, so the
 * date can still be changed. `null` everywhere else: another day's chip for
 * today is news there.
 */

import { createContext } from 'react'

export const RestingDayContext = createContext<string | null>(null)
