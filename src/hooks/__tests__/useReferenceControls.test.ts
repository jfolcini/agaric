import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useReferenceControls } from '@/hooks/useReferenceControls'

const setup = (count: number, inUse = false) =>
  renderHook((props) => useReferenceControls(props.target, props.count, props.inUse), {
    initialProps: { target: 'A', count, inUse },
  })

describe('useReferenceControls', () => {
  it('shows from six references up', () => {
    expect(setup(5).result.current).toBe(false)
    expect(setup(6).result.current).toBe(true)
  })

  it('shows for fewer while a filter, sort or kind is set', () => {
    const { result, rerender } = setup(1, true)
    expect(result.current).toBe(true)
    rerender({ target: 'A', count: 1, inUse: false })
    expect(result.current).toBe(false)
  })

  it('stays for its target while the list is read again, and not for the next', () => {
    const { result, rerender } = setup(6)
    rerender({ target: 'A', count: 0, inUse: false })
    expect(result.current).toBe(true)
    rerender({ target: 'B', count: 2, inUse: false })
    expect(result.current).toBe(false)
  })
})
