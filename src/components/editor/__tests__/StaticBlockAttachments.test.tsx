/** The picture viewer of a block's attachments: which pictures it shows, in which order and under which name. */

import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

const { mockReadAttachment, properties } = vi.hoisted(() => ({
  mockReadAttachment: vi.fn(),
  properties: [] as object[],
}))
vi.mock('@/lib/ipc-helpers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readAttachment: mockReadAttachment,
}))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      getBatchProperties: async () => ({ status: 'ok', data: { B1: properties } }),
    },
  }
})
const mockDownload = vi.hoisted(() => vi.fn())
vi.mock('@/lib/attachment-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  triggerDownload: mockDownload,
}))
vi.mock('@/hooks/useEnteredViewport', () => ({ useEnteredViewport: () => [true, () => {}] }))

import { StaticBlockAttachments } from '@/components/editor/StaticBlockAttachments'
import { _resetAttachmentObjectUrlsForTest } from '@/lib/attachment-object-urls'

const picture = (id: string) => ({
  id,
  filename: `${id}.png`,
  fs_path: `attachments/${id}`,
  mime_type: 'image/png',
  size_bytes: 1024,
})
const BYTES = new Uint8Array([137, 80, 78, 71])

describe('StaticBlockAttachments', () => {
  beforeEach(() => {
    _resetAttachmentObjectUrlsForTest()
    properties.length = 0
    mockReadAttachment.mockResolvedValue(BYTES)
    let made = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:mock/${++made}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a picture that loads while the viewer is open joins it, and the shown one stays', async () => {
    const user = userEvent.setup()
    let firstArrives: ((bytes: Uint8Array) => void) | undefined
    mockReadAttachment.mockImplementation((id: string) =>
      id === 'first'
        ? new Promise((resolve) => {
            firstArrives = resolve
          })
        : Promise.resolve(BYTES),
    )
    const { container } = render(
      <StaticBlockAttachments
        blockId="B1"
        attachments={[picture('first'), picture('second')]}
        inlineImages={[]}
      />,
    )
    await user.click(await screen.findByRole('button', { name: /second\.png in full screen/ }))
    expect(screen.getByRole('dialog', { name: 'second.png' })).toBeInTheDocument()
    expect(screen.queryByTestId('lightbox-counter')).not.toBeInTheDocument()
    await user.keyboard('++')
    expect(screen.getByTestId('lightbox-zoom-badge')).toHaveTextContent('150%')

    await act(async () => firstArrives?.(BYTES))
    expect(screen.getByTestId('lightbox-zoom-badge')).toHaveTextContent('150%')
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 of 2')
    expect(screen.getByRole('dialog', { name: 'second.png' })).toBeInTheDocument()

    await user.keyboard('0{ArrowLeft}')
    expect(screen.getByRole('dialog', { name: 'first.png' })).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('goes through every picture in stored order from the pressed one', async () => {
    const user = userEvent.setup()
    render(
      <StaticBlockAttachments
        blockId="B1"
        attachments={[picture('a'), picture('b'), picture('c')]}
        inlineImages={[]}
      />,
    )
    await user.click(await screen.findByRole('button', { name: /b\.png in full screen/ }))
    expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 of 3')
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('dialog', { name: 'c.png' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Download' }))
    expect(mockDownload).toHaveBeenCalledExactlyOnceWith(BYTES, 'image/png', 'c.png')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes with a picture that goes, and stays closed when it comes back', async () => {
    const user = userEvent.setup()
    const block = (ids: string[]) => (
      <StaticBlockAttachments blockId="B1" attachments={ids.map(picture)} inlineImages={[]} />
    )
    const { rerender } = render(block(['a', 'b']))
    await user.click(await screen.findByRole('button', { name: /b\.png in full screen/ }))
    rerender(block(['a']))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    rerender(block(['a', 'b']))
    expect(await screen.findByRole('button', { name: /b\.png in full screen/ })).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('names the picture by the caption, which it shows', async () => {
    properties.push({ key: 'image_caption', value_text: 'A caption' })
    const user = userEvent.setup()
    render(<StaticBlockAttachments blockId="B1" attachments={[picture('a')]} inlineImages={[]} />)
    await screen.findByDisplayValue('A caption')
    await user.click(screen.getByRole('button', { name: /in full screen/ }))
    const viewer = screen.getByRole('dialog', { name: 'A caption' })
    expect(within(viewer).getByTestId('lightbox-caption')).toHaveTextContent('A caption')
  })
})
