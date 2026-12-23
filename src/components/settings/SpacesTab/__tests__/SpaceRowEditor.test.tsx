/**
 * SpaceRowEditor: the accent colour. Its rename and delete have their own test
 * files; `SpacesTab.test.tsx` recolours a space and re-queries the list.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SpaceRowEditor } from '@/components/settings/SpacesTab/SpaceRowEditor'
import { t } from '@/lib/i18n'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const swatch = (color: string) => screen.getByRole('radio', { name: t(`tagList.color.${color}`) })

function renderRow(accent: string | null, onRefresh = vi.fn()) {
  const space = { id: 'SPACE_1', name: 'Work', accent_color: accent }
  const view = render(
    <SpaceRowEditor space={space} isLastSpace={false} onRefresh={onRefresh} emptiness={false} />,
  )
  return { ...view, onRefresh }
}

describe('SpaceRowEditor accent colour', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("picks the space's own colour, and none for a space without one or with one we do not know", () => {
    const { unmount } = renderRow('accent-rose')
    expect(screen.getAllByRole('radio', { checked: true })).toEqual([swatch('rose')])
    unmount()

    const none = renderRow(null)
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument()
    none.unmount()

    renderRow('accent-unknown')
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument()
  })

  it('reports a recolour that fails, keeps the colour picked and refreshes nothing', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({ set_property: () => Promise.reject(new Error('IPC offline')) }),
    )
    const { onRefresh } = renderRow('accent-blue')

    await userEvent.setup().click(swatch('violet'))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('space.accentFailed'))
    })
    expect(screen.getAllByRole('radio', { checked: true })).toEqual([swatch('blue')])
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('has no a11y violations', async () => {
    const { container } = renderRow('accent-blue')
    expect(await axe(container)).toHaveNoViolations()
  })
})
