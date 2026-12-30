import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Tag, Unlink } from 'lucide-react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { type AddFilterItem, AddFilterMenu } from '@/components/filters/AddFilterMenu'

const onSelect = vi.fn()

const items: AddFilterItem[] = [
  {
    key: 'tag',
    icon: Tag,
    label: 'Tag',
    example: '#work',
    description: 'Pages with this tag.',
    form: (close) => (
      <button type="button" onClick={close}>
        Use it
      </button>
    ),
  },
  { key: 'orphan', icon: Unlink, label: 'No links', onSelect },
  { key: 'used', icon: Tag, label: 'Used', disabled: true, onSelect },
]

const trigger = () => screen.getByRole('button', { name: 'Add filter' })

async function openMenu() {
  const user = userEvent.setup()
  render(<AddFilterMenu items={items} note="A tip" />)
  await user.click(trigger())
  return { user, dialog: await screen.findByRole('dialog', { name: 'Add filter' }) }
}

const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

describe('AddFilterMenu', () => {
  it('lists a row per filter, with its icon, its example and the note', async () => {
    const { dialog } = await openMenu()
    const rows = within(dialog).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual(['Tag#work', 'No links', 'Used'])
    for (const row of rows) expect(row.querySelectorAll('svg')).toHaveLength(1)
    expect(within(dialog).getByRole('note')).toHaveTextContent('A tip')
    expect(rows[2]).toBeDisabled()
    // Plain buttons: `role="menu"` would promise arrow keys.
    expect(within(dialog).queryByRole('menu')).toBeNull()
  })

  it('a row without a form adds its filter at once and closes', async () => {
    const { user } = await openMenu()
    onSelect.mockClear()
    await user.click(screen.getByRole('button', { name: 'No links' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
    await gone()
    await waitFor(() => expect(trigger()).toHaveFocus())
  })

  it('leaves the focus with what took it while the menu closed', async () => {
    const user = userEvent.setup()
    render(
      <>
        <input aria-label="Next" />
        <AddFilterMenu items={items} />
      </>,
    )
    const next = screen.getByRole('textbox', { name: 'Next' })
    await user.click(trigger())
    // `fireEvent`, since the menu gives its focus back a timer after the press.
    fireEvent.click(await screen.findByRole('button', { name: 'No links' }))
    act(() => next.focus())
    await user.keyboard('typed')
    expect(next).toHaveValue('typed')
  })

  it('a row with a form turns the menu into it, under a back arrow', async () => {
    const { user, dialog } = await openMenu()
    await user.click(screen.getByRole('button', { name: /^Tag/ }))
    expect(within(dialog).getByRole('heading', { name: 'Tag' })).toBeInTheDocument()
    expect(within(dialog).getByText('Pages with this tag.')).toBeInTheDocument()
    expect(within(dialog).queryByText('No links')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to all filters' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Use it' }))
    await gone()
  })

  it('back returns to the rows, on the one just left', async () => {
    const { user } = await openMenu()
    await user.click(screen.getByRole('button', { name: /^Tag/ }))
    await user.click(screen.getByRole('button', { name: 'Back to all filters' }))
    expect(screen.getByRole('button', { name: /^Tag/ })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'No links' })).toBeInTheDocument()
  })

  it('on a phone Back leaves the form for the rows, then the menu', async () => {
    const width = window.innerWidth
    window.innerWidth = 390
    onTestFinished(() => {
      window.innerWidth = width
    })
    const { user } = await openMenu()
    await user.click(screen.getByRole('button', { name: /^Tag/ }))
    expect(await screen.findByRole('button', { name: 'Use it' })).toBeInTheDocument()
    // A phone's Back is an Escape (`useAndroidBack`).
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Tag/ })).toHaveFocus())
    await user.keyboard('{Escape}')
    await gone()
  })

  it('opens on the rows again after a form was dismissed', async () => {
    const { user } = await openMenu()
    await user.click(screen.getByRole('button', { name: /^Tag/ }))
    await user.keyboard('{Escape}')
    await gone()
    expect(trigger()).toHaveFocus()
    await user.click(trigger())
    expect(await screen.findByRole('button', { name: 'No links' })).toBeInTheDocument()
  })

  it('a press on the button leaves the focus where it was', async () => {
    const user = userEvent.setup()
    render(
      <>
        <input aria-label="Search" />
        <AddFilterMenu items={items} />
      </>,
    )
    await user.click(screen.getByLabelText('Search'))
    await user.pointer({ keys: '[MouseLeft>]', target: trigger() })
    expect(screen.getByLabelText('Search')).toHaveFocus()
  })

  it('is off with nothing left to add', () => {
    render(<AddFilterMenu items={[]} />)
    expect(trigger()).toBeDisabled()
  })

  it('has no line under the rows without a note', async () => {
    render(<AddFilterMenu items={items} />)
    await userEvent.click(trigger())
    expect(await screen.findByRole('button', { name: 'No links' })).toBeInTheDocument()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('has no a11y violations as a menu and as a form', async () => {
    const { user } = await openMenu()
    expect(await axe(document.body)).toHaveNoViolations()
    await user.click(screen.getByRole('button', { name: /^Tag/ }))
    expect(await axe(document.body)).toHaveNoViolations()
  })
})
