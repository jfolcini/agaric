import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, expect, it } from 'vitest'

import { useFocusNear } from '@/hooks/useFocusNear'

/** Rows with two buttons each: one takes the row away at once, the other once a dialog has asked. */
function List({ start }: { start: string[] }) {
  const [names, setNames] = useState(start)
  const [asked, setAsked] = useState<string | null>(null)
  const ref = useFocusNear<HTMLDivElement>('li')
  const remove = (name: string) => setNames((all) => all.filter((n) => n !== name))
  return (
    <>
      <div ref={ref}>
        <ul>
          {names.map((name) => (
            <li key={name}>
              <button type="button" onClick={() => setAsked(name)}>
                Delete {name}
              </button>
              <button type="button" onClick={() => remove(name)}>
                Restore {name}
              </button>
            </li>
          ))}
        </ul>
        <button type="button">Add</button>
      </div>
      <input aria-label="Elsewhere" />
      {asked !== null &&
        createPortal(
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a Radix dialog is a div with the role, which the hook looks for
          <div role="dialog" aria-label="Sure?">
            <button type="button" onClick={() => remove(asked)}>
              Yes
            </button>
            <button type="button" onClick={() => setAsked(null)}>
              Close
            </button>
          </div>,
          document.body,
        )}
    </>
  )
}

const button = (name: string) => screen.getByRole('button', { name })

afterEach(() => document.documentElement.removeAttribute('data-pointer'))

it('goes to the same button of the row now in the place of the one that left', async () => {
  const user = userEvent.setup()
  render(<List start={['a', 'b', 'c']} />)
  button('Restore b').focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(button('Restore c')).toHaveFocus())
  // Past the end, the last row; with no row left, the list's first button.
  await user.keyboard('{Enter}')
  await waitFor(() => expect(button('Restore a')).toHaveFocus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(button('Add')).toHaveFocus())
})

it('waits for the dialog that asked', async () => {
  const user = userEvent.setup()
  render(<List start={['a', 'b']} />)
  button('Delete a').focus()
  await user.keyboard('{Enter}')
  button('Yes').focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByText('Delete a')).toBeNull())
  expect(button('Yes')).toHaveFocus()
  button('Close').focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(button('Delete b')).toHaveFocus())
})

it('takes no focus after a press, nor from what has it', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<List key="1" start={['a', 'b']} />)
  document.documentElement.setAttribute('data-pointer', '')
  await user.click(button('Restore a'))
  await waitFor(() => expect(screen.queryByText('Restore a')).toBeNull())
  expect(document.body).toHaveFocus()

  document.documentElement.removeAttribute('data-pointer')
  rerender(<List key="2" start={['a', 'b']} />)
  const field = screen.getByRole('textbox')
  button('Restore a').focus()
  field.focus()
  button('Restore a').click()
  await waitFor(() => expect(screen.queryByText('Restore a')).toBeNull())
  expect(field).toHaveFocus()
})

/** A list that draws three of its rows, from `from` on. *Pin* is off on `c`. */
function Window({ names, from }: { names: string[]; from: number }) {
  const ref = useFocusNear<HTMLUListElement>('li', (row) => names.includes(row.id))
  return (
    <ul ref={ref}>
      {names.slice(from, from + 3).map((name) => (
        <li key={name} id={name}>
          <input aria-label={`Name ${name}`} />
          <button type="button" disabled={name === 'c'}>
            Pin {name}
          </button>
        </li>
      ))}
    </ul>
  )
}

const names = ['a', 'b', 'c', 'd', 'e', 'f']

it('leaves a row that was only scrolled out alone, and counts from where a drawn one is now', async () => {
  const { rerender } = render(<Window names={names} from={0} />)
  button('Pin a').focus()
  rerender(<Window names={names} from={1} />)
  await waitFor(() => expect(screen.queryByText('Pin a')).toBeNull())
  await Promise.resolve()
  expect(document.body).toHaveFocus()

  rerender(<Window names={names} from={2} />)
  button('Pin e').focus()
  rerender(<Window names={names} from={3} />)
  await Promise.resolve()
  rerender(<Window names={names.filter((name) => name !== 'e')} from={3} />)
  await waitFor(() => expect(button('Pin f')).toHaveFocus())
})

it('passes over a row where the button is off, and takes its first field when no row has it on', async () => {
  const { rerender } = render(<Window names={['b', 'c', 'd']} from={0} />)
  button('Pin b').focus()
  rerender(<Window names={['c', 'd']} from={0} />)
  await waitFor(() => expect(button('Pin d')).toHaveFocus())
  rerender(<Window names={['c']} from={0} />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name c' })).toHaveFocus())
})
