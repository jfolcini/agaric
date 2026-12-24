/** PageIcon — which stored texts are drawn as a page's icon, and what a row without one shows. */

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { seedPageIcons } from '@/__tests__/helpers/page-icons'
import { PageIcon } from '@/components/common/PageIcon'
import { isOneEmoji } from '@/lib/page-icons'
import { useSpaceStore } from '@/stores/space'

const SPACE = 'SPACE_A'

beforeEach(() => useSpaceStore.setState({ currentSpaceId: SPACE }))

describe('isOneEmoji', () => {
  it.each([
    ['one emoji', '🌱'],
    ['a pictograph shown as an emoji by its selector', '❤️'],
    ['a pictograph without the selector', '☎'],
    ['a skin tone', '👍🏽'],
    ['a family with joiners', '👨‍👩‍👧‍👦'],
    ['a flag of two letters', '🇪🇸'],
    ['a flag of tags', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'],
    ['a keycap', '1️⃣'],
    ['the hash keycap', '#️⃣'],
    ['a keycap without the selector', '*⃣'],
    ['a digit’s keycap without the selector', '1\u20E3'],
  ])('takes %s', (_what, text) => {
    expect(isOneEmoji(text)).toBe(true)
  })

  it.each([
    ['the name of an icon', 'LiHome'],
    ['two emoji', '🌱🌳'],
    ['two flags', '🇪🇸🇫🇷'],
    ['half a flag', '🇪'],
    ['an emoji with a word behind it', '🌱 plant'],
    ['an emoji behind a space', ' 🌱'],
    ['a digit', '1'],
    ['a hash', '#'],
    ['an empty text', ''],
  ])('refuses %s', (_what, text) => {
    expect(isOneEmoji(text)).toBe(false)
  })
})

describe('PageIcon', () => {
  it('shows the icon of the page in the place of the glyph, hidden from screen readers', async () => {
    seedPageIcons(SPACE, { P1: '🌱' })
    const { container } = render(
      <button type="button">
        <PageIcon pageId="P1" fallback={<svg data-testid="glyph" />} />
        Garden
      </button>,
    )

    expect(container.querySelector('[data-page-icon]')).toHaveTextContent(/^🌱$/)
    expect(screen.queryByTestId('glyph')).toBeNull()
    expect(screen.getByRole('button', { name: 'Garden' })).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows the glyph, or nothing, for a page without an icon', () => {
    seedPageIcons(SPACE, { P2: '🌱' })
    const { container, rerender } = render(
      <PageIcon pageId="P1" fallback={<svg data-testid="glyph" />} />,
    )
    expect(screen.getByTestId('glyph')).toBeInTheDocument()

    rerender(<PageIcon pageId="P1" />)
    expect(container).toBeEmptyDOMElement()
  })
})
