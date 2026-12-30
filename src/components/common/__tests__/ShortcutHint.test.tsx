import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { ShortcutHint } from '@/components/common/ShortcutHint'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { resetAllShortcuts, setCustomShortcut, shortcutText } from '@/lib/keyboard-config'
import { __resetPlatformCacheForTests } from '@/lib/platform'

vi.mock('@/hooks/useKeyboardHints', () => ({ useKeyboardHints: vi.fn() }))

beforeEach(() => {
  vi.mocked(useKeyboardHints).mockReturnValue(true)
})

afterEach(() => {
  resetAllShortcuts()
  vi.restoreAllMocks()
  __resetPlatformCacheForTests()
})

function onMac() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
  )
  __resetPlatformCacheForTests()
}

describe('ShortcutHint', () => {
  it('draws the keys as they are set now, each on its keycap', async () => {
    setCustomShortcut('moveBlockUp', 'Alt + U')
    const { container } = render(<ShortcutHint ids={['moveBlockUp', 'moveBlockDown']} />)
    expect([...container.querySelectorAll('kbd')].map((kbd) => kbd.textContent)).toEqual([
      'Alt+U',
      'Ctrl+Shift+↓',
    ])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('draws a Mac’s keys on a Mac', () => {
    onMac()
    const { container } = render(<ShortcutHint ids={['collapseExpand']} />)
    expect(container).toHaveTextContent('⌘.')
  })

  it('draws nothing without a keyboard, nor for a shortcut there is not', () => {
    const { container, rerender } = render(<ShortcutHint ids={['noSuchShortcut']} />)
    expect(container).toBeEmptyDOMElement()
    vi.mocked(useKeyboardHints).mockReturnValue(false)
    rerender(<ShortcutHint ids={['collapseExpand']} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('shortcutText', () => {
  it('is the first of a shortcut’s keys, as the platform writes it', () => {
    expect(shortcutText('togglePageMode')).toBe('Ctrl+E')
    onMac()
    expect(shortcutText('togglePageMode')).toBe('⌘E')
    setCustomShortcut('togglePageMode', '')
    expect(shortcutText('togglePageMode')).toBe('No key')
  })
})
