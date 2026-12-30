/**
 * Tests for UnpairConfirmDialog — shared confirmation dialog.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { UnpairConfirmDialog } from '@/components/dialogs/UnpairConfirmDialog'
import type { PeerRef } from '@/lib/bindings'

const PIXEL: PeerRef = {
  peer_id: 'PEER_1',
  last_hash: null,
  last_sent_hash: null,
  streamed_at: null,
  synced_at: null,
  reset_count: 0,
  last_reset_at: null,
  cert_hash: null,
  device_name: 'Pixel 7',
  remote_device_name: null,
  last_address: null,
  endpoint_id: null,
  unpaired_by_peer_at_ms: null,
}

describe('UnpairConfirmDialog', () => {
  it('renders nothing when not open', () => {
    render(
      <UnpairConfirmDialog
        peerId={null}
        peers={[PIXEL]}
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
      />,
    )
    expect(screen.queryByText('Unpair “Pixel 7”?')).not.toBeInTheDocument()
  })

  it('renders title and description when open', () => {
    render(
      <UnpairConfirmDialog
        peerId="PEER_1"
        peers={[PIXEL]}
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
      />,
    )
    expect(screen.getByText('Unpair “Pixel 7”?')).toBeInTheDocument()
    expect(
      screen.getByText('It stops syncing. Your notes stay on both devices.'),
    ).toBeInTheDocument()
    // A stray Enter cancels.
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveClass('bg-destructive')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  })

  it('calls onConfirm when "Unpair" is clicked', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <UnpairConfirmDialog
        peerId="PEER_1"
        peers={[PIXEL]}
        onOpenChange={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Unpair' }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('calls onOpenChange(false) when Cancel is clicked', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <UnpairConfirmDialog
        peerId="PEER_1"
        peers={[PIXEL]}
        onOpenChange={onOpenChange}
        onConfirm={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: /Cancel/i }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('has no a11y violations', async () => {
    render(
      <UnpairConfirmDialog
        peerId="PEER_1"
        peers={[PIXEL]}
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
      />,
    )
    const results = await axe(document.body)
    expect(results).toHaveNoViolations()
  })
})
