/**
 * A property whose definition holds several values: PropertyRowEditor
 * shows its items as removable chips with an add control of the item type, and
 * writes the whole list (`value_list`), or deletes the property once the last
 * item goes.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow, makePageHeading, makePropertyRow, withOps } from '@/__tests__/fixtures'
import { typeDate } from '@/__tests__/helpers/date-field'
import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { PropertyRowEditor } from '@/components/properties/PropertyRowEditor'
import type { PropertyDefinition, PropertyList } from '@/lib/bindings'
import { formatCompactDate } from '@/lib/date-utils'
import { localPartsToDatetime } from '@/lib/datetime-value'
import { t } from '@/lib/i18n'
import { saveBeforeExit } from '@/lib/unanswered-writes'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

const written = withOps(makeBlockRow({ id: 'BLOCK_1' }))

function listDef(valueType: string, options: string | null = null): PropertyDefinition {
  return {
    key: 'tags',
    value_type: valueType,
    options,
    created_at: '2026-01-01T00:00:00Z',
    builtin: false,
    multiple: true,
  }
}

function renderList(def: PropertyDefinition, items: PropertyList | null, onWritten = vi.fn()) {
  const onSave = vi.fn()
  const view = render(
    <PropertyRowEditor
      blockId="BLOCK_1"
      prop={makePropertyRow({ key: 'tags', value_list: items })}
      def={def}
      onSave={onSave}
      onRefSaved={onWritten}
    />,
  )
  return { ...view, onSave, onWritten }
}

/** The list `set_property` was last asked to write. */
function writtenList(): unknown {
  const call = mockedInvoke.mock.calls.findLast(([cmd]) => cmd === 'set_property')
  return (call?.[1] as { value?: { value_list?: unknown } } | undefined)?.value?.value_list
}

const addInput = () => screen.getByLabelText(t('property.addListItem', { key: 'Tags' }))

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('ListEditor', () => {
  it('shows each item as a chip with its own remove button, and no scalar editor', () => {
    renderList(listDef('text'), ['alpha', 'b, c'])

    const group = screen.getByRole('group', { name: t('pageProperty.valueLabel', { key: 'Tags' }) })
    expect(within(group).getByText('alpha')).toBeInTheDocument()
    expect(within(group).getByText('b, c')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: t('property.removeListItem', { item: 'b, c' }) }),
    ).toBeInTheDocument()
    expect(screen.queryByDisplayValue(/alpha/)).not.toBeInTheDocument()
  })

  // An imported list needs no definition, so an undeclared key's list is
  // edited as a list of text, never flattened into one text.
  it('edits a list under an undeclared key as a list of text', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    render(
      <PropertyRowEditor
        blockId="BLOCK_1"
        prop={makePropertyRow({ key: 'tags', value_list: ['Smith, John', 3] })}
        def={undefined}
        onSave={vi.fn()}
      />,
    )

    const group = screen.getByRole('group', { name: t('pageProperty.valueLabel', { key: 'Tags' }) })
    expect(within(group).getByText('Smith, John')).toBeInTheDocument()
    expect(screen.queryByDisplayValue(/Smith/)).not.toBeInTheDocument()
    // No `onRefSaved`: the list writes whether or not a caller hears it.
    await user.type(addInput(), 'Doe{Enter}')

    await waitFor(() => expect(writtenList()).toEqual(['Smith, John', 3, 'Doe']))
  })

  it('removing an item writes the others, and hears the ops', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    const { onWritten, onSave } = renderList(listDef('text'), ['alpha', 'beta', 'gamma'])

    await user.click(
      screen.getByRole('button', { name: t('property.removeListItem', { item: 'beta' }) }),
    )

    await waitFor(() => expect(onWritten).toHaveBeenCalledTimes(1))
    expect(mockedInvoke).toHaveBeenCalledWith('set_property', {
      blockId: 'BLOCK_1',
      key: 'tags',
      value: {
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
        value_list: ['alpha', 'gamma'],
      },
    })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('the end of the app takes the item still being typed, and waits for its write', async () => {
    const user = userEvent.setup()
    let answer: (refs: typeof written) => void = () => {}
    stubInvoke({ set_property: () => new Promise((resolve) => (answer = resolve)) })
    renderList(listDef('text'), ['alpha'])
    await user.type(addInput(), 'beta')

    const ended = vi.fn()
    const end = saveBeforeExit().then(ended)
    await waitFor(() => expect(writtenList()).toEqual(['alpha', 'beta']))
    await act(async () => {})
    expect(ended).not.toHaveBeenCalled()
    await act(async () => {
      answer(written)
      await end
    })
    expect(ended).toHaveBeenCalledOnce()
  })

  it('removing the last item deletes the property', async () => {
    const user = userEvent.setup()
    stubInvoke({ delete_property: () => withOps({ block_id: 'BLOCK_1', key: 'tags' }) })
    const { onWritten } = renderList(listDef('text'), ['only'])

    await user.click(
      screen.getByRole('button', { name: t('property.removeListItem', { item: 'only' }) }),
    )

    await waitFor(() => expect(onWritten).toHaveBeenCalledTimes(1))
    expect(mockedInvoke).toHaveBeenCalledWith('delete_property', {
      blockId: 'BLOCK_1',
      key: 'tags',
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('set_property', expect.anything())
  })

  it('Enter in a text list adds the typed item after the others and clears the input', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('text'), ['alpha'])

    await user.type(addInput(), '  beta  {Enter}')

    await waitFor(() => expect(writtenList()).toEqual(['alpha', 'beta']))
    expect(addInput()).toHaveValue('')
  })

  it('the add field keeps the focus while its item is written, so the next one follows', async () => {
    const user = userEvent.setup()
    let finish = (): void => {}
    stubInvoke({
      set_property: () =>
        new Promise((resolve) => {
          finish = () => resolve(written)
        }),
    })
    renderList(listDef('text'), ['alpha'])

    await user.type(addInput(), 'beta{Enter}')
    await waitFor(() => expect(writtenList()).toEqual(['alpha', 'beta']))

    // A disabled field loses the focus, and the query table's cell closes on it.
    expect(addInput()).toBeEnabled()
    expect(addInput()).toHaveFocus()
    finish()
    await waitFor(() => expect(addInput()).toHaveValue(''))
    expect(addInput()).toHaveFocus()
  })

  it('leaving the field adds the typed item, and Escape drops it', async () => {
    stubInvoke({ set_property: () => written })
    const user = userEvent.setup()
    renderList(listDef('text'), ['Ana'])

    await user.type(addInput(), 'Bob{Escape}')
    expect(addInput()).toHaveValue('')
    await user.tab()
    expect(writtenList()).toBeUndefined()

    await user.type(addInput(), 'Cleo')
    await user.tab()
    await waitFor(() => expect(writtenList()).toEqual(['Ana', 'Cleo']))
    expect(addInput()).toHaveValue('')
  })

  it('an item written by a press shows once the press is over', async () => {
    const list = (items: PropertyList) => (
      <PropertyRowEditor
        blockId="BLOCK_1"
        prop={makePropertyRow({ key: 'tags', value_list: items })}
        def={listDef('text')}
        onSave={vi.fn()}
      />
    )
    const chip = (item: string) =>
      screen.queryByRole('button', { name: t('property.removeListItem', { item }) })
    const { rerender } = render(list(['Ana']))

    fireEvent.pointerDown(document.body, { button: 0, pointerType: 'mouse' })
    rerender(list(['Ana', 'Bob']))
    expect(chip('Bob')).toBeNull()
    fireEvent.pointerUp(document.body)
    await waitFor(() => expect(chip('Bob')).toBeInTheDocument())

    // A list that comes between the release and what it held back is the one that stays.
    fireEvent.pointerDown(document.body, { button: 0, pointerType: 'mouse' })
    rerender(list(['Ana']))
    fireEvent.pointerUp(document.body)
    rerender(list(['Ana', 'Bob', 'Cy']))
    await act(() => new Promise((resolve) => setTimeout(resolve)))
    expect(chip('Cy')).toBeInTheDocument()
  })

  it('an item the list holds is not added again', async () => {
    stubInvoke({ set_property: () => written })
    const user = userEvent.setup()
    renderList(listDef('text'), ['Ana'])
    await user.type(addInput(), 'Ana{Enter}')
    await waitFor(() => expect(addInput()).toHaveValue(''))
    expect(writtenList()).toBeUndefined()
  })

  it('a removal pressed while an item is written waits for it, and keeps the item', async () => {
    let release = (): void => {}
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    stubInvoke({
      set_property: async () => {
        await first
        return written
      },
    })
    const user = userEvent.setup()
    renderList(listDef('text'), ['Ana', 'Sam'])
    await user.type(addInput(), 'Bob')
    await user.click(
      screen.getByRole('button', { name: t('property.removeListItem', { item: 'Ana' }) }),
    )
    expect(writtenList()).toEqual(['Ana', 'Sam', 'Bob'])
    release()
    await waitFor(() => expect(writtenList()).toEqual(['Sam', 'Bob']))
  })

  it('an item refused is not in the next write', async () => {
    let refuse = true
    stubInvoke({
      set_property: () => {
        if (!refuse) return written
        refuse = false
        throw new Error('locked')
      },
    })
    const user = userEvent.setup()
    renderList(listDef('text'), ['Ana', 'Sam'])
    await user.type(addInput(), 'Bob{Enter}')
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(addInput()).toHaveValue('Bob')
    await user.clear(addInput())
    await user.click(
      screen.getByRole('button', { name: t('property.removeListItem', { item: 'Ana' }) }),
    )
    await waitFor(() => expect(writtenList()).toEqual(['Sam']))
  })

  it('writes the list as it changed elsewhere, not as it was opened', async () => {
    stubInvoke({ set_property: () => written })
    const user = userEvent.setup()
    const list = (items: PropertyList) => (
      <PropertyRowEditor
        blockId="BLOCK_1"
        prop={makePropertyRow({ key: 'tags', value_list: items })}
        def={listDef('text')}
        onSave={vi.fn()}
      />
    )
    const { rerender } = render(list(['Ana', 'Sam']))
    rerender(list(['Sam']))
    await user.type(addInput(), 'Bob{Enter}')
    await waitFor(() => expect(writtenList()).toEqual(['Sam', 'Bob']))
  })

  it('text that is no number stays in the field, and says so', async () => {
    stubInvoke({ set_property: () => written })
    const user = userEvent.setup()
    renderList(listDef('number'), [1])
    await user.type(addInput(), '4e{Enter}')
    expect(toast.error).toHaveBeenCalledWith(t('property.invalidNumber'))
    expect(addInput()).toHaveValue('4e')
    expect(writtenList()).toBeUndefined()
  })

  it('a blank item adds nothing', async () => {
    const user = userEvent.setup()
    renderList(listDef('url'), ['https://a.example'])

    await user.type(addInput(), '   {Enter}')

    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('the first item of a draft list writes a one-item list', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('text'), null)

    await user.type(addInput(), 'first{Enter}')

    await waitFor(() => expect(writtenList()).toEqual(['first']))
  })

  // As a `key:: value` line is read (#8050 J6-27).
  it('takes the commas of a text list as ends of items', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('text'), ['alpha'])

    await user.type(addInput(), 'beta, alpha, gamma, beta{Enter}')
    await waitFor(() => expect(writtenList()).toEqual(['alpha', 'beta', 'gamma']))
  })

  it('keeps the commas of an address', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('url'), [])

    await user.type(addInput(), 'https://example.com/a,b{Enter}')
    await waitFor(() => expect(writtenList()).toEqual(['https://example.com/a,b']))
  })

  it('Backspace takes the last item only once the field is empty', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('text'), ['alpha', 'beta'])

    await user.type(addInput(), 'g{Backspace}')
    expect(writtenList()).toBeUndefined()
    await user.keyboard('{Backspace}')
    await waitFor(() => expect(writtenList()).toEqual(['alpha']))
  })

  it('Backspace leaves the only item, with which the property and the field would go', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('text'), ['alpha'])

    await user.type(addInput(), '{Backspace}beta{Enter}')
    await waitFor(() => expect(writtenList()).toEqual(['alpha', 'beta']))
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(['set_property'])
  })

  it('adds nothing on the Enter that ends an input-method word', async () => {
    stubInvoke({ set_property: () => written })
    renderList(listDef('text'), ['alpha'])

    fireEvent.change(addInput(), { target: { value: 'にほん' } })
    fireEvent.keyDown(addInput(), { key: 'Enter', keyCode: 229 })
    await act(async () => {})
    expect(addInput()).toHaveValue('にほん')
    expect(writtenList()).toBeUndefined()
  })

  it('a number list adds a number', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('number'), [1])
    expect(addInput()).toHaveAttribute('inputmode', 'decimal')

    await user.type(addInput(), '2.5{Enter}')
    await waitFor(() => expect(writtenList()).toEqual([1, 2.5]))
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  it('a date list adds the day the date editor reads', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('date'), ['2026-01-02'])

    await typeDate(user, addInput(), '2026-05-01')

    await waitFor(() => expect(writtenList()).toEqual(['2026-01-02', '2026-05-01']))
    expect(addInput(), 'ready for the next day').toHaveFocus()
  })

  // Each item a canonical UTC value, shown and added in local time.
  it('a datetime list shows its items locally and adds a local date and time as UTC', async () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    try {
      // A worker that ignores `TZ` (Stryker's threads) skips.
      if (new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() !== 9) return
      const user = userEvent.setup()
      stubInvoke({ set_property: () => written })
      const { rerender } = renderList(listDef('datetime'), ['2026-11-14T08:30Z'])
      expect(screen.getByText('2026-11-14 09:30')).toBeInTheDocument()

      const label = t('property.addListItem', { key: 'Tags' })
      await typeDate(
        user,
        screen.getByLabelText(t('property.datetimeDateLabel', { label })),
        '2026-11-20',
      )
      const time = screen.getByLabelText(t('property.datetimeTimeLabel', { label }))
      fireEvent.change(time, { target: { value: '18:05' } })
      fireEvent.keyDown(time, { key: 'Enter' })

      await waitFor(() => expect(writtenList()).toEqual(['2026-11-14T08:30Z', '2026-11-20T17:05Z']))
      rerender(
        <PropertyRowEditor
          blockId="BLOCK_1"
          prop={makePropertyRow({
            key: 'tags',
            value_list: ['2026-11-14T08:30Z', '2026-11-20T17:05Z'],
          })}
          def={listDef('datetime')}
          onSave={vi.fn()}
        />,
      )
      expect(screen.getByLabelText(t('property.datetimeTimeLabel', { label }))).toHaveValue('')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('the datetime add fields keep the focus while the item is written, then clear for the next', async () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    try {
      // A worker that ignores `TZ` (Stryker's threads) skips.
      if (new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() !== 9) return
      const user = userEvent.setup()
      let finish = (): void => {}
      stubInvoke({
        set_property: () =>
          new Promise((resolve) => {
            finish = () => resolve(written)
          }),
      })
      renderList(listDef('datetime'), ['2026-11-14T08:30Z'])
      const label = t('property.addListItem', { key: 'Tags' })
      const date = screen.getByLabelText(t('property.datetimeDateLabel', { label }))
      const time = screen.getByLabelText(t('property.datetimeTimeLabel', { label }))

      await typeDate(user, date, '2026-11-20')
      await user.click(time)
      fireEvent.change(time, { target: { value: '18:05' } })
      fireEvent.keyDown(time, { key: 'Enter' })
      await waitFor(() => expect(writtenList()).toEqual(['2026-11-14T08:30Z', '2026-11-20T17:05Z']))

      // A disabled or remounted field loses the focus, and the query table's cell
      // closes on it.
      expect(time).toBeEnabled()
      expect(time).toHaveFocus()
      finish()
      await waitFor(() => expect(time).toHaveValue(''))
      expect(date).toHaveTextContent(t('taskRow.menuPickDate'))
      expect(time).toHaveFocus()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('a day picked without a time', () => {
    const label = t('property.addListItem', { key: 'Tags' })
    const date = () =>
      screen.getByRole('button', { name: t('property.datetimeDateLabel', { label }) })
    const time = () => screen.getByLabelText(t('property.datetimeTimeLabel', { label }))

    async function pickDay() {
      const clock = vi.spyOn(Date.prototype, 'toTimeString')
      clock.mockReturnValue('14:05:00 GMT+0000')
      onTestFinished(() => clock.mockRestore())
      stubInvoke({ set_property: () => written })
      const user = userEvent.setup()
      renderList(listDef('datetime'), [])
      await typeDate(user, date(), '2026-11-20')
      expect(date()).toHaveFocus()
      return user
    }
    /** A write reaches the backend a few promises after the blur. */
    const flushed = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    const writes = () => mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_property').length

    it('is written with the time it is once the fields are left', async () => {
      const user = await pickDay()
      await user.tab()
      expect(time()).toHaveFocus()
      expect(writes()).toBe(0)
      await user.tab()
      await waitFor(() =>
        expect(writtenList()).toEqual([localPartsToDatetime('2026-11-20', '14:05')]),
      )
      expect(date()).toHaveTextContent(t('taskRow.menuPickDate'))
    })

    it.each(['its button', 'the time'])(
      'is written at the end of the app from %s',
      async (from) => {
        const user = await pickDay()
        if (from === 'the time') await user.tab()
        await act(() => saveBeforeExit())
        expect(writtenList()).toEqual([localPartsToDatetime('2026-11-20', '14:05')])
      },
    )

    it('is written once, with the time typed after it', async () => {
      const user = await pickDay()
      await user.type(time(), '0930')
      await user.tab()
      await waitFor(() => expect(writes()).toBe(1))
      expect(writtenList()).toEqual([localPartsToDatetime('2026-11-20', '09:30')])
    })

    it('waits while another window has the focus, and is written if the app ends there', async () => {
      const user = await pickDay()
      // What the browser sends then: the field stays the active element.
      fireEvent.blur(date())
      await flushed()
      expect(writes()).toBe(0)
      expect(date()).toHaveTextContent(formatCompactDate('2026-11-20'))

      // Nor does the browser send one as the field is left then.
      vi.spyOn(HTMLElement.prototype, 'blur').mockImplementationOnce(() => {})
      let answer = () => {}
      stubInvoke({
        set_property: () => new Promise((resolve) => (answer = () => resolve(written))),
      })
      let ended = false
      const end = saveBeforeExit().then(() => {
        ended = true
      })
      await flushed()
      expect(writes()).toBe(1)
      expect(ended).toBe(false)
      await act(async () => {
        answer()
        await end
      })
      await user.tab()
      await user.tab()
      await flushed()
      expect(writes()).toBe(1)
    })

    it('waits while its button opens and shuts the calendar, which keeps the focus', async () => {
      const user = await pickDay()
      for (const expanded of ['true', 'false']) {
        // A Mac gives a pressed button no focus of its own.
        expect(fireEvent.mouseDown(date())).toBe(false)
        expect(date()).toHaveFocus()
        await user.click(date())
        expect(date()).toHaveAttribute('aria-expanded', expanded)
      }
      await flushed()
      expect(writes()).toBe(0)
      expect(date()).toHaveTextContent(formatCompactDate('2026-11-20'))
    })

    it('goes on Escape, and waits while another is picked', async () => {
      const user = await pickDay()
      await user.click(date())
      expect(date()).not.toHaveFocus()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(date()).toHaveFocus())
      expect(date()).toHaveTextContent(formatCompactDate('2026-11-20'))
      await user.keyboard('{Escape}')
      expect(date()).toHaveTextContent(t('taskRow.menuPickDate'))
      await user.tab({ shift: true })
      expect(date()).not.toHaveFocus()
      await flushed()
      expect(writes()).toBe(0)
    })
  })

  it('a select list offers only the options not yet in it, and adds the one picked', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => written })
    renderList(listDef('select', '["red","green","blue"]'), ['green'])

    const picker = addInput()
    expect(within(picker).queryByRole('option', { name: 'green' })).not.toBeInTheDocument()
    await user.selectOptions(picker, 'blue')

    await waitFor(() => expect(writtenList()).toEqual(['green', 'blue']))
  })

  it('a ref list shows each target by title and adds the page picked', async () => {
    const user = userEvent.setup()
    useResolveStore.setState({
      cache: new Map([
        [keyFor('SPACE_TEST', 'PAGE_A'), { title: 'Alpha page', deleted: false, resolved: true }],
      ]),
      version: useResolveStore.getState().version + 1,
    })
    stubInvoke({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'PAGE_A', content: 'Alpha page' }),
        makePageHeading({ id: 'PAGE_B', content: 'Beta page' }),
      ],
      list_reference_classes: () => [],
      set_property: () => written,
    })
    const { onWritten } = renderList(listDef('ref'), ['PAGE_A'])

    expect(screen.getByText('Alpha page')).toBeInTheDocument()
    await user.click(addInput())
    await screen.findByRole('button', { name: 'Beta page' })
    // The picker offers only the pages the list does not hold yet.
    expect(screen.queryByRole('button', { name: 'Alpha page' })).not.toBeInTheDocument()
    // Nor is the held one new.
    await user.type(screen.getByRole('textbox', { name: 'Search pages...' }), 'alpha page')
    expect(screen.queryByTestId('ref-picker-create-page')).not.toBeInTheDocument()
    await user.clear(screen.getByRole('textbox', { name: 'Search pages...' }))
    await user.click(await screen.findByRole('button', { name: 'Beta page' }))

    await waitFor(() => expect(writtenList()).toEqual(['PAGE_A', 'PAGE_B']))
    expect(onWritten).toHaveBeenCalledTimes(1)
  })

  it('a refused write says so, and hears no ops', async () => {
    const user = userEvent.setup()
    stubInvoke({ set_property: () => Promise.reject(new Error('refused')) })
    const { onWritten } = renderList(listDef('text'), ['alpha'])

    await user.type(addInput(), 'beta{Enter}')

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('pageProperty.saveFailed')),
    )
    expect(onWritten).not.toHaveBeenCalled()
  })

  // A list a definition of one value does not take still shows, as one line.
  it('a list under a definition of one value shows in the scalar editor as its text', () => {
    renderList({ ...listDef('text'), multiple: false }, ['alpha', 'b, c'])

    expect(screen.getByLabelText(t('pageProperty.valueLabel', { key: 'Tags' }))).toHaveValue(
      'alpha, "b, c"',
    )
  })

  it('marks a list only when an item does not fit the definition', () => {
    const unfitMark = (value: string) =>
      screen.queryByRole('button', { name: t('property.unfitReview', { key: 'Tags', value }) })
    const { unmount } = renderList(listDef('select', '["red","green"]'), ['red', 'green'])
    expect(unfitMark('red, green')).not.toBeInTheDocument()
    unmount()

    renderList(listDef('select', '["red","green"]'), ['red', 'blue'])
    expect(unfitMark('red, blue')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = renderList(listDef('select', '["red","green"]'), ['red'])
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
