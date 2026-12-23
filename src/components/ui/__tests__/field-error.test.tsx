import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'

describe('FieldError', () => {
  it('is announced, and describes the field that points at it', async () => {
    const { container } = render(
      <div>
        <Input aria-label="Address" aria-invalid aria-describedby="address-error" />
        <FieldError id="address-error">Enter an address such as 192.168.1.20</FieldError>
      </div>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an address such as 192.168.1.20')
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription(
      'Enter an address such as 192.168.1.20',
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  it('is small text, larger on touch, 4 px under the field', () => {
    render(<FieldError>Wrong</FieldError>)
    expect(screen.getByRole('alert')).toHaveClass('mt-1', 'text-xs', 'coarse:text-sm')
  })

  it('takes role={undefined} for an error shown while the user still types', () => {
    render(<FieldError role={undefined}>Wrong</FieldError>)
    expect(screen.getByText('Wrong')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
