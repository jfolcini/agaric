/**
 * Tests SettingRow: the label names the control, the description
 * describes it, and the row still lays out without a control id.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type * as React from 'react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { Input } from '@/components/ui/input'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { t } from '@/lib/i18n'

function NamedRow(): React.ReactElement {
  return (
    <SettingRow label="Reminder time" description="When to remind you." controlId="reminder">
      <Input id="reminder" type="time" aria-describedby={settingDescriptionId('reminder')} />
    </SettingRow>
  )
}

describe('SettingRow', () => {
  it('names the control by its label', async () => {
    const user = userEvent.setup()
    render(<NamedRow />)

    const input = screen.getByLabelText('Reminder time')
    expect(input).toHaveAttribute('id', 'reminder')

    await user.click(screen.getByText('Reminder time'))
    expect(input).toHaveFocus()
  })

  it('resolves aria-describedby to the description', () => {
    render(<NamedRow />)

    expect(screen.getByLabelText('Reminder time')).toHaveAccessibleDescription(
      'When to remind you.',
    )
  })

  it('renders a plain title and no description id without a controlId', () => {
    const { container } = render(
      <SettingRow label="Reset onboarding" description="Show the tips again.">
        <button type="button">Reset</button>
      </SettingRow>,
    )

    expect(container.querySelector('label')).toBeNull()
    expect(screen.getByText('Reset onboarding').tagName).toBe('P')
    expect(screen.getByText('Show the tips again.')).not.toHaveAttribute('id')
    // No ⓘ either, with nothing more to say.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Reset'])
  })

  it('omits the description paragraph when none is given', () => {
    const { container } = render(
      <SettingRow label="Theme" controlId="theme">
        <Input id="theme" />
      </SettingRow>,
    )

    expect(container.querySelector(`#${settingDescriptionId('theme')}`)).toBeNull()
    expect(container.querySelectorAll('[data-slot="setting-row"] p')).toHaveLength(0)
  })

  it('keeps what more there is to know behind an ⓘ named after the setting', async () => {
    const user = userEvent.setup()
    render(
      <SettingRow label="Theme" description="How the app looks." info="It never syncs.">
        <button type="button">Pick</button>
      </SettingRow>,
    )
    expect(screen.queryByText('It never syncs.')).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: t('settings.moreAbout', { setting: 'Theme' }) }),
    )

    expect(await screen.findByText('It never syncs.')).toBeInTheDocument()
  })

  it('has no a11y violations with and without a controlId', async () => {
    const { container } = render(
      <>
        <NamedRow />
        <SettingRow label="Reset onboarding" description="Show the tips again.">
          <button type="button">Reset</button>
        </SettingRow>
      </>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
