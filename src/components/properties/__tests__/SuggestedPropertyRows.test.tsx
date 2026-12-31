/**
 * The empty rows a block's tags offer it: grouped under the tag they
 * come from, edited in the key's definition type (text when undeclared),
 * saving only a filled value, and hidden by their remove button. A key the
 * block shows a row for already is not offered.
 */

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { deferred } from '@/__tests__/helpers/invoke'
import { SuggestedPropertyRows } from '@/components/properties/SuggestedPropertyRows'
import type { PropertyDefinition, SuggestedProperty } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { formatPropertyName } from '@/lib/property-utils'

const SUGGESTIONS: SuggestedProperty[] = [
  { key: 'isbn', tag_id: 'TAG1', tag_name: 'book' },
  { key: 'pages', tag_id: 'TAG2', tag_name: 'book/novel' },
  { key: 'genre', tag_id: 'TAG2', tag_name: 'book/novel' },
]
const PAGES_DEF: PropertyDefinition = {
  key: 'pages',
  value_type: 'number',
  options: null,
  created_at: '',
  builtin: false,
}
const DEFS = [PAGES_DEF]

const onSave = vi.fn(async () => true)
const onDelete = vi.fn()
const onWritten = vi.fn()

function renderRows(shownKeys: string[] = []) {
  return render(
    <SuggestedPropertyRows
      blockId="BLOCK"
      suggestions={SUGGESTIONS}
      definitions={DEFS}
      shownKeys={new Set(shownKeys)}
      onSave={onSave}
      onWritten={onWritten}
      onDelete={onDelete}
    />,
  )
}

function input(key: string): HTMLInputElement {
  return screen.getByLabelText(t('pageProperty.valueLabel', { key: formatPropertyName(key, t) }))
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('SuggestedPropertyRows', () => {
  it("heads each tag's rows once and types a row by its definition", () => {
    renderRows()
    expect(screen.getByText(t('property.suggestedFrom', { tag: 'book' }))).toBeInTheDocument()
    expect(screen.getByText(t('property.suggestedFrom', { tag: 'book/novel' }))).toBeInTheDocument()
    expect(input('isbn')).toHaveAttribute('type', 'text')
    expect(input('pages')).toHaveAttribute('inputmode', 'decimal')
  })

  it('saves a filled row and nothing for one left empty', async () => {
    const user = userEvent.setup()
    renderRows()
    await user.click(input('pages'))
    await user.tab()
    await user.type(input('isbn'), '  ')
    await user.tab()
    expect(onSave).not.toHaveBeenCalled()
    await user.clear(input('isbn'))
    await user.type(input('isbn'), '978')
    await user.tab()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith('isbn', undefined, '978')
  })

  it('takes off what a removed row wrote, once it is written, and nothing a failed write left out', async () => {
    const user = userEvent.setup()
    const removeIsbn = () =>
      user.click(
        screen.getByRole('button', {
          name: t('pageProperty.deletePropertyLabel', { key: 'Isbn' }),
        }),
      )
    const write = deferred<boolean>()
    onSave.mockReturnValueOnce(write.promise)
    const { unmount } = renderRows()
    await user.type(input('isbn'), '978')
    await removeIsbn()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onDelete).not.toHaveBeenCalled()
    await act(async () => write.resolve(true))
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('isbn')
    unmount()

    onDelete.mockClear()
    onSave.mockResolvedValueOnce(false)
    renderRows()
    await user.type(input('isbn'), '978')
    await removeIsbn()
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('hides a row its remove button dismisses, and a key already shown', async () => {
    const user = userEvent.setup()
    renderRows(['pages'])
    expect(screen.queryByTestId('suggested-property-pages')).not.toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: t('pageProperty.deletePropertyLabel', { key: 'Isbn' }) }),
    )
    expect(screen.queryByTestId('suggested-property-isbn')).not.toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })

  // As both surfaces do: a saved key is shown by the surface, once its write returns.
  function Surface({
    write,
    suggestions = SUGGESTIONS,
  }: {
    write: Promise<void>
    suggestions?: SuggestedProperty[]
  }) {
    const [held, setHeld] = useState<ReadonlySet<string>>(new Set())
    return (
      <>
        <input aria-label="elsewhere" />
        <SuggestedPropertyRows
          blockId="BLOCK"
          suggestions={suggestions}
          definitions={[
            ...DEFS,
            { ...PAGES_DEF, key: 'genre', value_type: 'text', multiple: true },
          ]}
          shownKeys={held}
          onSave={async (key) => {
            await write
            setHeld((prev) => new Set(prev).add(key))
            return true
          }}
          onWritten={() => setHeld((prev) => new Set(prev).add('genre'))}
          onDelete={onDelete}
        />
        <button type="button">Add property</button>
      </>
    )
  }

  it('gives the next field the focus a saved row held', async () => {
    const user = userEvent.setup()
    const write = deferred<void>()
    render(<Surface write={write.promise} />)
    await user.type(input('isbn'), '978')
    await user.tab()
    // The row keeps the focus, on its remove button, until its value is stored.
    expect(screen.getByTestId('suggested-property-isbn')).toContainElement(
      document.activeElement as HTMLElement,
    )
    await act(async () => write.resolve())

    expect(screen.queryByTestId('suggested-property-isbn')).not.toBeInTheDocument()
    expect(input('pages')).toHaveFocus()
  })

  it('gives it on although the rows were drawn again before the value was stored', async () => {
    const user = userEvent.setup()
    const write = deferred<void>()
    const { rerender } = render(<Surface write={write.promise} />)
    await user.type(input('isbn'), '978')
    await user.tab()
    rerender(<Surface write={write.promise} />)
    await act(async () => write.resolve())

    expect(input('pages')).toHaveFocus()
  })

  it('goes on from the row that was filled, not from the first', async () => {
    const user = userEvent.setup()
    const write = deferred<void>()
    render(<Surface write={write.promise} />)
    await user.type(input('pages'), '320')
    await user.tab()
    await act(async () => write.resolve())

    expect(screen.queryByTestId('suggested-property-pages')).not.toBeInTheDocument()
    expect(screen.getByLabelText(t('property.addListItem', { key: 'Genre' }))).toHaveFocus()
  })

  // A sheet takes a lost focus on itself, and Tab then starts again from its top.
  it.each([
    { left: 'one skipped above', offered: SUGGESTIONS.slice(0, 2), filled: 'pages', remain: 1 },
    { left: 'none', offered: SUGGESTIONS.slice(0, 1), filled: 'isbn', remain: 0 },
  ])('gives the focus to what follows the rows after the last one, with $left', async (c) => {
    const user = userEvent.setup()
    const write = deferred<void>()
    render(<Surface write={write.promise} suggestions={c.offered} />)
    await user.type(input(c.filled), '978')
    await user.tab()
    await act(async () => write.resolve())

    expect(screen.queryAllByTestId(/^suggested-property-/)).toHaveLength(c.remain)
    expect(screen.getByRole('button', { name: 'Add property' })).toHaveFocus()
  })

  it('leaves the focus where the user took it while the value was stored', async () => {
    const user = userEvent.setup()
    const write = deferred<void>()
    render(<Surface write={write.promise} />)
    await user.type(input('isbn'), '978')
    await user.click(screen.getByLabelText('elsewhere'))
    await act(async () => write.resolve())

    expect(screen.queryByTestId('suggested-property-isbn')).not.toBeInTheDocument()
    expect(screen.getByLabelText('elsewhere')).toHaveFocus()
  })

  it('passes over a following row that left too', async () => {
    const user = userEvent.setup()
    const write = deferred<void>()
    render(<Surface write={write.promise} />)
    await user.type(input('pages'), '3')
    await user.type(input('isbn'), '978')
    await user.tab()
    await act(async () => write.resolve())

    expect(screen.queryByTestId('suggested-property-pages')).not.toBeInTheDocument()
    expect(screen.getByLabelText(t('property.addListItem', { key: 'Genre' }))).toHaveFocus()
  })

  it('has no a11y violations', async () => {
    const { container } = renderRows()
    expect(await axe(container)).toHaveNoViolations()
  })
})
