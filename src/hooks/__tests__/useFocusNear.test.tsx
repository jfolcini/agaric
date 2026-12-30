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
