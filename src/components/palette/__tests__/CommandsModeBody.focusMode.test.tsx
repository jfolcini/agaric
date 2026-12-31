/**
 * The palette's *Focus mode* command: found by other words, run once the palette has closed; and
 * that it is remembered among the recents, where *Quit Agaric* is not.
 */

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { CommandsModeBody } from '@/components/palette/CommandsModeBody'
import { Command, CommandList } from '@/components/ui/command'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { t } from '@/lib/i18n'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { TOGGLE_FOCUS_MODE_EVENT } from '@/lib/overlay-events'
import { getRecentCommands } from '@/stores/recent-commands'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => false) }))

const ROW = 'palette-cmd-toggle-focus-mode'
const heard: string[] = []
const onToggle = () => heard.push('toggled')

const open = (query: string) => {
  useCommandPaletteStore.setState({ query })
  return render(
    <Command label={t('palette.dialogTitle')} shouldFilter={false}>
      <CommandList>
        <CommandsModeBody onEscalate={vi.fn()} onClose={() => heard.push('closed')} t={t} />
      </CommandList>
    </Command>,
  )
}

beforeEach(() => {
  localStorage.clear()
  heard.length = 0
  window.addEventListener(TOGGLE_FOCUS_MODE_EVENT, onToggle)
})

afterEach(() => {
  window.removeEventListener(TOGGLE_FOCUS_MODE_EVENT, onToggle)
  useCommandPaletteStore.setState({ query: '' })
  vi.mocked(usePhoneLayout).mockReturnValue(false)
})

it('is an action with its keys, and runs once the palette has closed', async () => {
  const { container } = open('')
  const row = within(screen.getByTestId('palette-commands-action')).getByTestId(ROW)
  const lastKey = getShortcutKeys('toggleFocusMode').split(' ').at(-1) as string
  expect(row).toHaveTextContent(lastKey)
  expect(await axe(container)).toHaveNoViolations()

  await userEvent.setup().click(row)
  expect(heard).toEqual(['closed', 'toggled'])
})

it('is found by another word for it', () => {
  open('>zen')
  expect(screen.getByTestId(ROW)).toBeInTheDocument()
})

it('is not offered on a phone, which has no room for it', () => {
  vi.mocked(usePhoneLayout).mockReturnValue(true)
  open('')
  expect(screen.getByTestId('palette-commands-action')).toBeInTheDocument()
  expect(screen.queryByTestId(ROW)).not.toBeInTheDocument()
})

it('is remembered among the recents; Quit is not, which would end the next start with one key', async () => {
  const user = userEvent.setup()
  open('')
  await user.click(screen.getByTestId(ROW))
  await user.click(screen.getByTestId('palette-cmd-quit'))
  expect(getRecentCommands().map(({ id }) => id)).toEqual(['toggle-focus-mode'])
})
