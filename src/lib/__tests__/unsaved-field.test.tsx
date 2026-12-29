import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { keepOpenForUnsavedField, leaveUnsavedField, unsavedField } from '@/lib/unsaved-field'

function Field({ onLeave }: { onLeave: (text: string) => void }) {
  const [text, setText] = useState('stored')
  return (
    <input
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onLeave(text)}
      {...unsavedField(text !== 'stored', () => setText('stored'))}
    />
  )
}

/** Whether a surface around the field stays open on this Escape. */
function staysOpen(): boolean {
  const event = new Event('keydown', { cancelable: true })
  keepOpenForUnsavedField(event)
  return event.defaultPrevented
}

describe('unsavedField', () => {
  it('Enter leaves the field', async () => {
    const onLeave = vi.fn()
    render(<Field onLeave={onLeave} />)
    await userEvent.type(screen.getByRole('textbox'), '!{Enter}')
    expect(onLeave).toHaveBeenCalledExactlyOnceWith('stored!')
    expect(screen.getByRole('textbox')).not.toHaveFocus()
  })

  it('the first Escape puts the stored value back, and the next is the surface’s', async () => {
    render(<Field onLeave={vi.fn()} />)
    const field = screen.getByRole('textbox')
    await userEvent.type(field, '!')
    expect(staysOpen()).toBe(true)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(field).toHaveValue('stored')
    expect(field).toHaveFocus()
    expect(staysOpen()).toBe(false)
  })

  it('a press outside leaves a field with a change, and no other', async () => {
    const onLeave = vi.fn()
    render(<Field onLeave={onLeave} />)
    await userEvent.click(screen.getByRole('textbox'))
    leaveUnsavedField()
    expect(onLeave).not.toHaveBeenCalled()
    await userEvent.type(screen.getByRole('textbox'), '!')
    leaveUnsavedField()
    expect(onLeave).toHaveBeenCalledExactlyOnceWith('stored!')
  })
})
