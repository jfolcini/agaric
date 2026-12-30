/**
 * UnpairConfirmDialog — shared confirmation dialog for unpairing a device.
 *
 * Used by both PairingDialog and DeviceManagement to avoid duplication.
 */

import type React from 'react'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import type { PeerRef } from '@/lib/bindings'
import { peerDisplayNameOrId } from '@/lib/peer-display-name'

interface UnpairConfirmDialogProps {
  /** The peer asked about; the dialog is open while there is one. */
  peerId: string | null
  peers: readonly PeerRef[]
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
  className?: string
}

export function UnpairConfirmDialog({
  peerId,
  peers,
  onOpenChange,
  onConfirm,
  className,
}: UnpairConfirmDialogProps): React.ReactElement {
  return (
    <ConfirmDialog
      open={!!peerId}
      onOpenChange={onOpenChange}
      titleKey="device.unpairConfirmTitle"
      descriptionKey="device.unpairConfirmDescription"
      confirmKey="device.unpairButton"
      variant="destructive"
      values={{
        deviceName: peerDisplayNameOrId(
          peers.find((p) => p.peer_id === peerId),
          peerId ?? '',
        ),
      }}
      onConfirm={onConfirm}
      className={className}
    />
  )
}
