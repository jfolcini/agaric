import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { NestedRenameDialog } from '@/components/dialogs/NestedRenameDialog'
import { useIsMobile } from '@/hooks/useIsMobile'
import { askNestedRename, type NestedRename } from '@/lib/nested-rename'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: vi.fn(() => false) }))

const renamed = (name: string): NestedRename => ({
  id: name,
  from: `Health/${name}`,
  to: `Wellness/${name}`,
})

async function ask(
  renames: string[],
  taken: string[] = [],
  kind: 'pages' | 'tags' = 'pages',
  spaced: string[] = [],
): Promise<{ answer: Promise<boolean>; dialog: HTMLElement }> {
  render(
    <>
      <textarea aria-label="Notes" />
      <NestedRenameDialog />
    </>,
  )
  screen.getByLabelText('Notes').focus()
  let answer: Promise<boolean> = Promise.resolve(false)
  act(() => {
    answer = askNestedRename(kind, {
      renames: renames.map(renamed),
      taken: taken.map(renamed),
      spaced: spaced.map(renamed),
    })
  })
  return { answer, dialog: await screen.findByTestId('nested-rename-dialog') }
}

const lines = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole('listitem')
    .map((line) => line.textContent)

const NO_REGION = { rules: { region: { enabled: false } } }

describe.each([
  ['desktop', false],
  ['phone', true],
])('NestedRenameDialog on %s', (_name, isMobile) => {
  beforeEach(() => {
    vi.mocked(useIsMobile).mockReturnValue(isMobile)
  })

  it('shows nothing until a question is asked', () => {
    render(<NestedRenameDialog />)
    expect(screen.queryByTestId('nested-rename-dialog')).not.toBeInTheDocument()
  })

  it('asks about one page', async () => {
    const { answer, dialog } = await ask(['Meal plan'])
    expect(dialog).toHaveAccessibleName('Rename the page under it too?')
    expect(lines(dialog)).toEqual(['Health/Meal plan → Wellness/Meal plan'])
    expect(within(dialog).getAllByRole('list')).toHaveLength(1)
    expect(await axe(document.body, NO_REGION)).toHaveNoViolations()

    await userEvent.click(screen.getByRole('button', { name: 'Rename 1 page' }))

    expect(await answer).toBe(true)
    await waitFor(() =>
      expect(screen.queryByTestId('nested-rename-dialog')).not.toBeInTheDocument(),
    )
  })

  it('shows five of seven pages and counts the others', async () => {
    const { answer, dialog } = await ask(['1', '2', '3', '4', '5', '6', '7'])
    expect(dialog).toHaveAccessibleName('Rename the 7 pages under it too?')
    expect(lines(dialog)).toEqual([
      'Health/1 → Wellness/1',
      'Health/2 → Wellness/2',
      'Health/3 → Wellness/3',
      'Health/4 → Wellness/4',
      'Health/5 → Wellness/5',
      'and 2 more',
    ])
    expect(await axe(document.body, NO_REGION)).toHaveNoViolations()

    await userEvent.click(screen.getByRole('button', { name: 'Only this page' }))

    expect(await answer).toBe(false)
  })

  it('says which page is left out, and why', async () => {
    const { answer, dialog } = await ask(['Meal plan'], ['Sleep'])
    expect(lines(dialog)).toEqual([
      'Health/Meal plan → Wellness/Meal plan',
      'Health/Sleep keeps its name: Wellness/Sleep exists already',
    ])
    expect(await axe(document.body, NO_REGION)).toHaveNoViolations()
    await userEvent.keyboard('{Escape}')
    expect(await answer).toBe(false)
  })

  it('asks about tags in their words', async () => {
    const { answer, dialog } = await ask(['a', 'b', 'c'], [], 'tags', ['my site'])
    expect(dialog).toHaveAccessibleName('Rename the 3 tags under it too?')
    expect(lines(dialog).at(-1)).toBe(
      "Health/my site keeps its name: a new tag name can't contain spaces",
    )
    expect(screen.getByRole('button', { name: 'Rename 3 tags' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Only this tag' }))
    expect(await answer).toBe(false)
  })

  it('takes no answer from the keys of someone typing notes, and gives the caret back', async () => {
    const answered = vi.fn()
    const { answer, dialog } = await ask(['Meal plan'])
    void answer.then(answered)
    // The edit of the notes does not end, as it would when the focus left for elsewhere.
    expect(dialog).toHaveAttribute('data-editor-portal', '')

    await userEvent.keyboard(' {Enter}')
    expect(answered).not.toHaveBeenCalled()

    await userEvent.keyboard('{Escape}')
    expect(await answer).toBe(false)
    await waitFor(() => expect(screen.getByLabelText('Notes')).toHaveFocus())
  })

  it('keeps its lines while it slides out', async () => {
    const real = window.getComputedStyle.bind(window)
    const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const animationName = el.getAttribute('data-state') === 'closed' ? 'exit' : 'enter'
      return new Proxy(real(el, pseudo), {
        get: (style, key) =>
          key === 'animationName' ? animationName : (Reflect.get(style, key) as unknown),
      })
    })
    onTestFinished(() => styles.mockRestore())
    const { answer, dialog } = await ask(['a', 'b'], ['c'])
    const shown = lines(dialog)

    await userEvent.keyboard('{Escape}')
    expect(await answer).toBe(false)

    expect(dialog).toHaveAttribute('data-state', 'closed')
    expect(lines(dialog)).toEqual(shown)
  })

  it('answers a question still open with no when another is asked', async () => {
    const { answer } = await ask(['Meal plan'])
    let second: Promise<boolean> = Promise.resolve(false)
    act(() => {
      second = askNestedRename('pages', { renames: ['a', 'b'].map(renamed), taken: [], spaced: [] })
    })
    expect(await answer).toBe(false)
    await userEvent.click(await screen.findByRole('button', { name: 'Rename 2 pages' }))
    expect(await second).toBe(true)
  })
})
