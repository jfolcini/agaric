import { invoke } from '@tauri-apps/api/core'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { UnsavedMark } from '@/components/editor/UnsavedMark'
import { markSaved, markUnsaved } from '@/lib/unsaved-edits'

describe('UnsavedMark', () => {
  it('marks a block whose save failed, until its text is saved', async () => {
    stubInvoke(vi.mocked(invoke), { save_draft: () => null, delete_draft: () => null })
    const { container } = render(<UnsavedMark blockId="B1" className="" />)
    expect(container).toBeEmptyDOMElement()

    await act(() => markUnsaved('B1', 'typed', 'old'))

    expect(screen.getByTestId('block-not-saved')).toHaveTextContent('Not saved')
    expect(await axe(container)).toHaveNoViolations()

    act(() => markSaved('B1'))

    expect(container).toBeEmptyDOMElement()
  })

  it('leaves another block unmarked', async () => {
    stubInvoke(vi.mocked(invoke), { save_draft: () => null })
    const { container } = render(<UnsavedMark blockId="B2" className="" />)

    await act(() => markUnsaved('B1', 'typed', 'old'))

    expect(container).toBeEmptyDOMElement()
  })
})
