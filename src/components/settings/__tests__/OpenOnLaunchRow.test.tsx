/** Tests for OpenOnLaunchRow: the choice is stored for this device, and the next launch opens it. */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { OpenOnLaunchRow } from '@/components/settings/OpenOnLaunchRow'
import { t } from '@/lib/i18n'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const PERSONAL = SEED_IDS.SPACE_PERSONAL
const WORK = SEED_IDS.SPACE_WORK
const LAST_USED = '__last_used__'

const choice = () => screen.getByRole('combobox', { name: t('settings.spaces.openOnLaunchLabel') })

beforeEach(async () => {
  localStorage.clear()
  seedBlocks()
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({}, { fallback: async (command, args) => dispatch(command, args) }),
  )
  useSpaceStore.setState({ currentSpaceId: PERSONAL, availableSpaces: [], isReady: true })
  await useSpaceStore.getState().refreshAvailableSpaces()
})

describe('OpenOnLaunchRow', () => {
  it('offers Last used, the default, and each space', async () => {
    const { container } = render(<OpenOnLaunchRow />)

    expect(choice()).toHaveValue(LAST_USED)
    expect(
      within(choice())
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([t('settings.spaces.lastUsed'), 'Personal', 'Work'])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('stores the chosen space without switching to it, and the next launch opens it', async () => {
    const user = userEvent.setup()
    render(<OpenOnLaunchRow />)

    await user.selectOptions(choice(), WORK)

    expect(useSpaceStore.getState().currentSpaceId).toBe(PERSONAL)
    // A relaunch: the store starts unready on the persisted space.
    useSpaceStore.setState({ currentSpaceId: PERSONAL, availableSpaces: [], isReady: false })
    await useSpaceStore.getState().refreshAvailableSpaces()
    expect(useSpaceStore.getState().currentSpaceId).toBe(WORK)
  })

  it('goes back to Last used when chosen', async () => {
    const user = userEvent.setup()
    writePreference(PREFERENCES.defaultSpace, WORK)
    render(<OpenOnLaunchRow />)
    expect(choice()).toHaveValue(WORK)

    await user.selectOptions(choice(), LAST_USED)

    expect(readPreference(PREFERENCES.defaultSpace)).toBeNull()
    expect(choice()).toHaveValue(LAST_USED)
  })
})
