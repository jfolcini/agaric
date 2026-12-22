/**
 * PairingDialog -- modal dialog for device pairing.
 *
 * Pairing only works when exactly one of the two devices shows a code (the
 * "host") and the other enters it (the "joiner"). The dialog opens directly on
 * the host path (this device's own code, no upfront question) because that is
 * the common case and a device is pairable the moment the dialog is open.
 * Choosing to enter a code instead — via the "Have a code from the other
 * device?" affordance on the host screen — is what declares the joiner role;
 * that switch cancels the host's own session first (`cancelPairing`) so this
 * device stops offering a code it is no longer showing. The two roles' UI stays
 * mutually exclusive by construction — `role` is a single value, not two
 * booleans. Only the host path calls `pairingMutations.start()`; only the
 * joiner path renders the entry form/QR-scanner and calls
 * `pairingMutations.confirm()`. All three pairing-state mutations go through
 * `@/lib/pairing-mutations`, never through `commands.*` directly; see that
 * module for the ordering invariant.
 *
 * Sections (each extracted as a sub-component for testability):
 *  1. QR code + passphrase display (PairingQrDisplay) — host only
 *  2. Passphrase entry (PairingEntryForm) — joiner only
 *  3. List of already-paired devices (PairingPeersList) — either role, only
 *     when there is one (the Settings page behind owns the empty state)
 *
 * Props: open (boolean), onOpenChange (callback), triggerRef (optional).
 *
 * On a phone (`usePhoneLayout`) the dialog renders as a bottom Sheet via
 * `useDialogOrSheet('dialog')`; pairing is a core phone-first flow. Both paths
 * share the same controlled `open` / `onOpenChange` API.
 */

import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { UnpairConfirmDialog } from '@/components/dialogs/UnpairConfirmDialog'
import { InternetFallbackOffer } from '@/components/peers/InternetFallbackOffer'
import { PairingEntryForm } from '@/components/peers/PairingEntryForm'
import { PairingPeersList } from '@/components/peers/PairingPeersList'
import { PairingQrDisplay } from '@/components/peers/PairingQrDisplay'
import { PairingWaitingState } from '@/components/peers/PairingWaitingState'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { useIpcCommand } from '@/hooks/useIpcCommand'
// The OS's own report that it is dropping this app's packets, and the wake lock
// that stops it happening in the first place. See each hook's docs.
import { useOsNetworkBlock } from '@/hooks/useOsNetworkBlock'
import { usePollingQuery } from '@/hooks/usePollingQuery'
import { useScreenWakeLock } from '@/hooks/useScreenWakeLock'
import { mapPeerRefToInfo } from '@/hooks/useSyncTrigger'
import { announce } from '@/lib/announcer'
import { unwrap } from '@/lib/app-error'
import type { PairingInfo, PeerRef, ScannedPeerCandidate } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import type { UiCopy } from '@/lib/i18n'
import { notify } from '@/lib/notify'
// The three commands that write this device's pending-pairing marker, wrapped
// at their definitions in the device-scoped queue that orders them (and bounds
// them). Nothing here may reach for `commands.startPairing` / `confirmPairing`
// / `cancelPairing` directly: an unqueued call re-opens the arm-vs-clear
// ordering races for every caller. Read that module before
// touching any of the call sites below.
import { pairingMutations } from '@/lib/pairing-mutations'
// The rejection strings the Rust responder puts on the wire, in the one module
// both this dialog and `useSyncEvents` read them from. Keep the matcher below
// referring to the BINDING: a re-inlined literal would satisfy the
// cross-language guard's value comparison while the matcher itself drifted, so
// the guard checks for the reference too.
import { PAIRING_PROOF_REQUIRED_MESSAGE, PEER_NOT_PAIRED_MESSAGE } from '@/lib/pairing-rejections'
import { useSyncStore } from '@/stores/sync'

interface PairingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  triggerRef?: React.RefObject<HTMLButtonElement | null>
}

const PAIRING_TIMEOUT_SECONDS = 300 // 5 minutes

// How often the joiner polls `list_peer_refs` while waiting for the peer to
// appear (TOFU-pin on first authenticated connection). No push notification
// distinguishes "a peer just got pinned" from the generic sync events, so this
// is a plain interval poll.
const PAIRING_PEER_POLL_INTERVAL_MS = 2000

// Twice the backend's dial budget (`CONNECT_TIMEOUT`): a dial that can get
// through has done so by then, so the joiner says what to try instead.
const NO_ANSWER_HINT_AFTER_SECONDS = 20

/** Whether a joiner's wait, `waitCountdown` seconds short of its TTL, has outlasted the dial. */
function outlastedDial(waitCountdown: number | null): boolean {
  return (
    waitCountdown !== null &&
    waitCountdown <= PAIRING_TIMEOUT_SECONDS - NO_ANSWER_HINT_AFTER_SECONDS
  )
}

// Each known peer's row when a pairing window opened.
type KnownPeers = Map<string, PeerRef>

function byPeerId(peers: PeerRef[]): KnownPeers {
  return new Map(peers.map((p) => [p.peer_id, p]))
}

/**
 * How `now` shows a pairing completed since `before`, the peer's row when the
 * window opened: `'pinned'` for a peer id absent then, or a row held unpinned
 * (a half-finished earlier attempt) that has its endpoint; `'revived'` for a
 * listed peer that had unpaired this device and whose mark a session cleared.
 * A listed peer with no mark is left out: nothing tells its re-pair from a
 * healthy pair's background sync.
 */
function pairingEvidence(before: PeerRef | undefined, now: PeerRef): 'pinned' | 'revived' | null {
  if (before === undefined) return 'pinned'
  if (before.endpoint_id === null && now.endpoint_id !== null) return 'pinned'
  return before.unpaired_by_peer_at_ms != null && now.unpaired_by_peer_at_ms == null
    ? 'revived'
    : null
}

interface DialTarget {
  address: string
  port: number
}

/** A scanned QR's `SocketAddr` (`192.168.1.20:5000`, `[fe80::1]:5000`), or `null`. */
function parseDialTarget(addr: string | undefined): DialTarget | null {
  const m = addr === undefined ? null : /^(?:\[([^\]]+)\]|([^\s:[\]]+)):(\d{1,5})$/.exec(addr)
  const address = m?.[1] ?? m?.[2]
  const port = Number(m?.[3])
  return address !== undefined && port >= 1 && port <= 65_535 ? { address, port } : null
}

// A single union value (rather than `isHost` + `isJoiner` booleans) so "both
// roles at once" is not representable.
type PairingRole = 'host' | 'joiner'

// The joiner's local phase within its own role. 'entry' is the passphrase-input
// form; 'waiting' is entered after `confirm_pairing` resolves and lasts until
// the peer is observed (success), a wire-level rejection is observed (failure),
// or the TTL elapses (timeout) — at which point it returns to 'entry' with an
// affordance to retype. A single union value for the same reason `PairingRole`
// is one.
type JoinerPhase = 'entry' | 'waiting'

// A poll result carries the id of the wait it was fetched FOR, captured when
// the request starts. The dialog is mounted unconditionally by
// `DeviceManagement` and `usePollingQuery` never clears its `data` when
// `enabled` flips false, so the previous attempt's peer list is still there
// when the next wait begins, before that wait's own first fetch resolves.
// Judging a fresh baseline against that leftover list would report a peer the
// user just unpaired as brand new.
//
// The token travels WITH the data: "some fetch started after waiting began"
// would not establish that the value currently in `data` came from it, since
// `usePollingQuery` leaves the old value in place until the new request
// resolves.
interface PolledPeerRefs {
  session: number
  peers: PeerRef[]
}

/** `m:ss` for a live countdown, `null` once it has run out or before it starts. */
function formatCountdown(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function PairingDialog({
  open,
  onOpenChange,
  triggerRef,
}: PairingDialogProps): React.ReactElement | null {
  const [role, setRole] = useState<PairingRole>('host')
  const [pairingInfo, setPairingInfo] = useState<PairingInfo | null>(null)
  const [words, setWords] = useState<[string, string, string, string]>(['', '', '', ''])
  const [peers, setPeers] = useState<PeerRef[]>([])
  const [loading, setLoading] = useState(false)
  const [pairLoading, setPairLoading] = useState(false)
  const [error, setError] = useState<UiCopy | null>(null)
  const [unpairPeerId, setUnpairPeerId] = useState<string | null>(null)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [entryMode, setEntryMode] = useState<'manual' | 'scan'>('manual')
  // Guard against accidentally closing the dialog mid-handshake.
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false)
  // Joiner-only waiting state (see `JoinerPhase`) and its own TTL countdown,
  // bounded by the same pending-pairing TTL the host's QR session uses
  // (`PAIRING_TIMEOUT_SECONDS`).
  const [joinerPhase, setJoinerPhase] = useState<JoinerPhase>('entry')
  const [waitCountdown, setWaitCountdown] = useState<number | null>(null)
  // What the joiner's wait is dialling, read off the scanned QR when it begins.
  const [dialTarget, setDialTarget] = useState<DialTarget | null>(null)

  const { t } = useTranslation()

  // Hold the screen awake for the lifetime of THIS dialog and nothing more. On
  // Android 15+ a sleeping screen moves the app's uid into
  // `FIREWALL_CHAIN_BACKGROUND` and every packet is dropped, which makes a
  // first-ever pair impossible while both devices display "Waiting for the
  // other device…".
  //
  // Keyed on `open` rather than on `awaitingPairResult`: the daemon's
  // dormant → active transition, the mDNS announce, and the peer's discovery of
  // it all happen in the seconds AFTER the dialog opens and BEFORE either
  // waiting state is entered.
  useScreenWakeLock(open)

  // If the OS blocks us anyway (the user pressed the power button, a policy
  // revoked the lock, an OEM ignores it), say so instead of spinning to the
  // 5-minute TTL. This is the platform stating its own firewall decision, not an
  // inference from silence.
  const osNetworkBlock = useOsNetworkBlock()

  const dialogRef = useRef<HTMLDivElement>(null)
  const retryBtnRef = useRef<HTMLButtonElement>(null)
  // Tracks the paste-focus setTimeout so we can cancel it on unmount and
  // avoid focusing a stale DOM node.
  const pendingFocusRef = useRef<number | null>(null)
  // True while this device MAY hold BACKEND-side pairing state that a
  // `cancelPairing` would tear down. Gates every `cancelPairing` call
  // (close/unmount cleanup, explicit Cancel, switching to the joiner path) so
  // we never fire one when there is nothing armed.
  //
  // "May": both edges are deliberately pessimistic, because the ref exists to
  // make sure a marker never outlives the dialog. It is set the moment an arming
  // IPC is DISPATCHED (not when it resolves — see `initHost` and `executePair`'s
  // `call`), and cleared only once a clear has actually succeeded. Being wrong
  // in that direction costs one redundant, idempotent `cancel_pairing` DELETE;
  // the other direction leaves a live pairing window nothing on this device
  // knows about.
  //
  // Both roles arm the DB-side pending-pairing marker (the host in
  // `start_pairing`, the joiner in `confirm_pairing`), so the ref tracks "is
  // anything armed on the backend", not "did the host start a QR session";
  // otherwise the joiner's Cancel on the waiting screen would leave the marker
  // armed for the rest of its TTL, still able to admit an unpaired device.
  const backendArmedRef = useRef(false)
  // Snapshot of known peers and their pins taken the instant waiting begins, so
  // the poll below can detect a genuinely NEW pin (the TOFU-pin signal) rather
  // than false-triggering on peers that were already paired before this attempt.
  //
  // `null` means the baseline is UNKNOWN — the authoritative read failed. It
  // must never be conflated with "no peers known": with an empty baseline,
  // every peer this device was ALREADY paired with looks brand new to the first
  // successful poll, and the dialog reports a false "Device paired
  // successfully". The success effect therefore fails CLOSED on `null` and
  // adopts the first poll as the baseline instead.
  const baselinePeersRef = useRef<KnownPeers | null>(new Map())
  // Monotonic id of the current wait, bumped the instant a wait begins. Scopes
  // poll results to the attempt they are judged against; see `PolledPeerRefs`.
  const waitSessionRef = useRef(0)
  // The host a scanned v2 QR named, held from the scan until the user presses
  // Pair (they review the words first). `null` for a typed passphrase, a v1 QR,
  // or a bare-string QR: the backend races this against mDNS and never depends
  // on it. A ref because nothing renders it; cleared in `resetRoleState` so a
  // scan from one attempt cannot ride along into the next.
  const scannedPeerRef = useRef<ScannedPeerCandidate | null>(null)

  // Clear any pending paste-focus timer on unmount so we never touch a
  // detached DOM node after the dialog closes.
  useEffect(
    () => () => {
      if (pendingFocusRef.current !== null) {
        window.clearTimeout(pendingFocusRef.current)
        pendingFocusRef.current = null
      }
    },
    [],
  )

  // Helper: query word inputs from the DOM (Input component doesn't forward refs)
  const getWordInputs = useCallback(
    () =>
      dialogRef.current
        ? Array.from(
            dialogRef.current.querySelectorAll<HTMLInputElement>('.pairing-word-inputs input'),
          )
        : [],
    [],
  )

  const syncSetState = useSyncStore((s) => s.setState)
  // A device rejects a bad pairing proof with `PAIRING_PROOF_REQUIRED_MESSAGE`
  // (sync_daemon/server.rs); that reaches this dialog via the generic
  // `sync:error` Tauri event → `useSyncStore.setState('error', message)`
  // (useSyncEvents.ts). Reading the store's `error` field reuses that signal
  // instead of adding a second listener.
  //
  // It fires for BOTH roles: the proof gate runs on the responder, which raises
  // the same message on its own event sink, and which side dials first is daemon
  // timing, not a user choice. The two origins are indistinguishable here by
  // design — one matcher, one code path.
  const syncError = useSyncStore((s) => s.error)
  // The device that sent it, which scopes a host's not-paired refusal.
  const syncErrorPeerId = useSyncStore((s) => s.errorPeerId)

  // Host-only: mint a passphrase + QR code via the shared useIpcCommand hook.
  // Both calls in `initHost` below share one error banner copy.
  const { execute: executeStartPairing } = useIpcCommand<void, PairingInfo>({
    // Queued at the command's DEFINITION (in `@/lib/pairing-mutations`), not at
    // the call sites, so "ordered and bounded" is a property of the command
    // rather than something each caller has to remember.
    call: () => pairingMutations.start(),
    module: 'PairingDialog',
    errorLogMessage: 'Failed to start pairing',
    onSuccess: (info) => {
      // `backendArmedRef` is deliberately NOT set here: `initHost` sets it
      // before this call is dispatched, and arming on resolution is a race.
      setPairingInfo(info)
      setCountdown(PAIRING_TIMEOUT_SECONDS)
    },
    onError: (err) => {
      setError(
        t('pairing.startFailed', {
          message: formatErrorForDisplay(err),
        }),
      )
    },
  })

  // Shared by both roles: refresh the paired-devices list. Never calls
  // `startPairing` — read-only, so it's safe for the joiner path too.
  const { execute: executeLoadPeers } = useIpcCommand<void, PeerRef[]>({
    call: () => commands.listPeerRefs().then((r) => unwrap(r)),
    module: 'PairingDialog',
    errorLogMessage: 'Failed to load paired devices',
    onSuccess: (peerList) => {
      setPeers(peerList)
      // Keep the shared sync store in step with the dialog's local peer list so
      // StatusPanel / sidebar dot stay correct.
      useSyncStore.getState().setPeers(peerList.map(mapPeerRefToInfo))
    },
    onError: (err) => {
      setError(
        t('pairing.startFailed', {
          message: formatErrorForDisplay(err),
        }),
      )
    },
  })

  // Host path: only entry point that calls `startPairing`.
  const initHost = useCallback(async () => {
    setRole('host')
    setLoading(true)
    setError(null)
    // Drop the previous window's baseline BEFORE the arm. `start_pairing` and
    // the peer read race each other inside the `Promise.all` below, so
    // `pairingInfo` (and with it the poll's arming condition) can land while the
    // new baseline is still in flight; the old snapshot would then judge a fresh
    // window and report an ALREADY-paired peer as a fresh pair. `null` =
    // UNKNOWN, so any poll that slips through fails closed and adopts a baseline
    // instead. `loading` gates the poll for the same window; this is the belt to
    // that braces, for two overlapping `initHost` runs.
    baselinePeersRef.current = null
    // Record the arm HERE, before `start_pairing` is dispatched, never in its
    // `onSuccess`: arming on resolution leaves a window in which a close sees
    // `backendArmedRef` false, tears nothing down, and then watches `onSuccess`
    // arm a device-global marker for its full 5-minute TTL with no dialog behind
    // it. Once the IPC is out, this device owns whatever it creates. This runs
    // before `initHost`'s first `await`, so even a close in the same tick sees
    // it.
    backendArmedRef.current = true
    // `executeStartPairing` is queued (see `@/lib/pairing-mutations`) so a clear
    // dispatched after this arm — by a close, or by a Cancel — can never
    // overtake it. `executeLoadPeers` is a read and stays off the queue: it
    // must neither be delayed by, nor delay, a pending clear.
    const [, peerList] = await Promise.all([executeStartPairing(), executeLoadPeers()])
    // The host's baseline for its own success detection, from the same read that
    // fills the paired-devices list. As with the joiner's confirm-time snapshot,
    // a failed read becomes an explicitly UNKNOWN baseline rather than an empty
    // one, so the success effect fails closed.
    baselinePeersRef.current = peerList ? byPeerId(peerList) : null
    // Open the wait id only once the baseline is in place — a poll that
    // started before this point is stamped with the previous id and is
    // discarded rather than judged against a baseline it predates.
    waitSessionRef.current += 1
    setLoading(false)
  }, [executeStartPairing, executeLoadPeers])

  // Joiner path: never calls `startPairing` — only refreshes the peers list
  // so the paired-devices section still has something to show.
  const initJoiner = useCallback(async () => {
    setRole('joiner')
    setLoading(true)
    setError(null)
    await executeLoadPeers()
    setLoading(false)
  }, [executeLoadPeers])

  // The Retry button re-runs whichever role's init failed.
  const handleRetry = useCallback(() => {
    if (role === 'host') {
      void initHost()
    } else if (role === 'joiner') {
      void initJoiner()
    }
  }, [role, initHost, initJoiner])

  // Cleanup-side cancelPairing — fires when the dialog closes or unmounts, but
  // ONLY if something is actually armed on the backend (`backendArmedRef`,
  // either role).
  //
  // Closing the host dialog genuinely disarms the pairing window, so a joiner
  // mid-attempt can no longer complete pairing after the host closed its dialog.
  const { execute: executeCancelPairingCleanup } = useIpcCommand<void, void>({
    call: () => pairingMutations.cancel(),
    module: 'PairingDialog',
    errorLogMessage: 'cancelPairing on close/unmount failed',
    logLevel: 'warn',
    onError: () => {
      notify.error(t('pairing.cancelFailed'))
    },
  })

  // Opening the dialog resets local state and starts a fresh host session every
  // time `open` flips true: this device shows its own code immediately (no
  // upfront role question). That DOES fire a backend call on every open
  // (`start_pairing`, which arms the 5-minute pending-pairing marker and wakes
  // the sync daemon), an accepted trade: the host must be pairable the moment
  // the dialog is open. Switching to the joiner path cancels this session (see
  // `handleSwitchToJoiner`).
  useEffect(() => {
    if (!open) return
    // oxlint-disable-next-line react/set-state-in-effect -- opening starts a fresh host session; this clears the previous session's backend-issued pairing code before `start_pairing` re-arms the daemon; see #4407
    setPairingInfo(null)
    // A scan belongs to one joiner attempt. Every place that clears the typed
    // words has to clear this too, or the previous attempt's host rides along
    // into the next one and the daemon dials a device the user is not pairing
    // with, for the whole pairing window.
    scannedPeerRef.current = null
    setWords(['', '', '', ''])
    setPeers([])
    setError(null)
    setCountdown(null)
    setEntryMode('manual')
    setJoinerPhase('entry')
    setWaitCountdown(null)
    backendArmedRef.current = false
    // A reopen must not race the clear the previous close left in flight:
    // `cancel_pairing`'s DELETE and `start_pairing`'s upsert touch the same
    // pending-pairing row, so an un-awaited clear landing after the new arm would
    // delete the window the user is looking at. `initHost` puts its arm on the
    // shared mutation queue, which already holds the previous close's clear, so
    // the arm cannot overtake it.
    void initHost()
  }, [open, initHost])

  // Cancel the pairing session on the backend when the dialog closes or
  // unmounts, but only if something is armed (`backendArmedRef`).
  useEffect(() => {
    if (!open) return
    return () => {
      if (backendArmedRef.current) {
        backendArmedRef.current = false
        // A React cleanup function cannot be async, so this clear is necessarily
        // fire-and-forget. The queue inside `executeCancelPairingCleanup` makes
        // that safe: the clear runs after any arm still in flight (so it deletes
        // the row that arm creates) and before any arm a reopen dispatches next.
        void executeCancelPairingCleanup()
      }
    }
  }, [open, executeCancelPairingCleanup])

  // Countdown timer — only re-run effect when active/inactive changes.
  const countdownActive = countdown !== null && countdown > 0
  const isExpired = countdown !== null && countdown <= 0
  useEffect(() => {
    if (!countdownActive) return

    const interval = setInterval(() => {
      setCountdown((prev) => {
        if (prev === null || prev <= 1) {
          clearInterval(interval)
          return 0
        }
        return prev - 1
      })
    }, 1000)

    return () => clearInterval(interval)
  }, [countdownActive])

  // Announce countdown crossings at SR-relevant thresholds only (1 minute,
  // 30 seconds, 10 seconds, expired), not every tick.
  useEffect(() => {
    if (countdown === null) return
    if (countdown === 60) {
      announce(t('announce.pairingCountdownMinute'))
    } else if (countdown === 30 || countdown === 10) {
      announce(t('announce.pairingCountdown', { seconds: countdown }))
    } else if (countdown === 0) {
      announce(t('announce.pairingExpired'))
    }
  }, [countdown, t])

  // The two shapes of "this device is holding a pairing window open and does not
  // yet know whether it completed": the host's un-expired QR, and the joiner's
  // post-confirm wait. They are the same situation seen from the two ends of one
  // handshake, and completion is observable to both in exactly one way — a new
  // row in `list_peer_refs`, written when a device TOFU-pins its counterpart.
  // One flag drives both the poll and the success effect below, so the two roles
  // cannot drift apart.
  //
  // `!loading && Boolean(pairingInfo)` is the render gate on the QR block below,
  // verbatim: the host's window is live for exactly as long as its code is on
  // screen. `!loading` is load-bearing: `initHost` holds `loading` from before it
  // calls `start_pairing` until after the baseline snapshot and the wait-id bump
  // are in place, so without it the poll arms the instant `start_pairing`
  // resolves, while the baseline is still the PREVIOUS attempt's. The first poll
  // would then find every already-paired peer "new" and announce "Device paired
  // successfully" for a pair that never happened.
  const hostWindowShowing = role === 'host' && !loading && Boolean(pairingInfo) && !isExpired
  const awaitingPairResult = open && (joinerPhase === 'waiting' || hostWindowShowing)

  // While a pairing window is open, poll `list_peer_refs` for the TOFU-pin that
  // is the ONLY observable evidence the passphrase matched.
  //
  // The wait id is read when the request STARTS, so a response that lands after
  // the wait it belongs to has ended is recognisable as stale.
  const pollPeerRefs = useCallback(async (): Promise<PolledPeerRefs> => {
    const session = waitSessionRef.current
    const rows = await commands.listPeerRefs().then((r) => unwrap(r))
    return { session, peers: rows }
  }, [])
  const { data: polled } = usePollingQuery<PolledPeerRefs>(pollPeerRefs, {
    intervalMs: PAIRING_PEER_POLL_INTERVAL_MS,
    // `open` flipping to `false` does NOT unmount this component:
    // `if (!open) return null` (below) sits after every hook, so without this
    // the poll keeps firing `list_peer_refs` every 2s on a closed dialog.
    // (`awaitingPairResult` folds `open` in.)
    enabled: awaitingPairResult,
  })

  // Success: a row shows `pairingEvidence` against the snapshot taken when the
  // window was armed. This is the ONLY path allowed to claim the pairing
  // succeeded: a device pins its counterpart only after its own proof comparison
  // passes.
  //
  // Runs for BOTH roles (see `awaitingPairResult`). The joiner snapshots its
  // baseline when `confirm_pairing` resolves; the host snapshots it in
  // `initHost`, the instant `start_pairing` arms its window.
  useEffect(() => {
    if (!awaitingPairResult || !polled) return
    // Left over from a previous wait (or from before this one's first fetch
    // resolved): carries no information about this attempt, and must stay out
    // of the baseline-adoption path below.
    if (polled.session !== waitSessionRef.current) return
    const polledPeers = polled.peers
    const known = baselinePeersRef.current
    if (known === null) {
      // Baseline unknown (the confirm-time read failed). Fail closed: adopt this
      // first successful poll as the baseline so only peers that appear AFTER it
      // can resolve the wait. A pin landing before this poll is missed and the
      // wait falls through to the TTL, which beats claiming success for a peer
      // that predates the attempt.
      baselinePeersRef.current = byPeerId(polledPeers)
      return
    }
    const evidence = polledPeers
      .map((p) => pairingEvidence(known.get(p.peer_id), p))
      .find((e) => e !== null)
    if (!evidence) return
    // The pairing COMPLETED. A fresh pin consumed this device's pending-pairing
    // marker, so disarm the ref before `onOpenChange(false)` below, or the
    // close/unmount cleanup would fire a `cancel_pairing` that owns nothing,
    // racing whatever arms the marker next. A revived peer's key was held
    // already, so no bind cleared the marker; the backend clears it only when
    // both devices are recent enough to say how they admitted each other, so
    // the close still does.
    if (evidence === 'pinned') backendArmedRef.current = false
    setPeers(polledPeers)
    useSyncStore.getState().setPeers(polledPeers.map(mapPeerRefToInfo))
    setJoinerPhase('entry')
    setWaitCountdown(null)
    setWords(['', '', '', ''])
    // The host's QR and its countdown describe a window that has now been
    // consumed; clearing them is the host-side equivalent of the joiner's wait
    // teardown above, and stops a spent code from showing before the parent
    // honours `onOpenChange(false)`.
    setPairingInfo(null)
    setCountdown(null)
    notify.success(t('pairing.pairSuccessMessage'))
    onOpenChange(false)
  }, [polled, awaitingPairResult, t, onOpenChange])

  // Failure: the responder's wire-level proof rejection reaches this device as a
  // generic `sync:error` → `useSyncStore` error string (see `syncError` above).
  // A stale pre-existing store error cannot be mistaken for a fresh rejection:
  // `call` (below) runs `syncSetState('idle')` right after `confirm_pairing`
  // resolves, clearing `error` before waiting begins.
  //
  // `PEER_NOT_PAIRED_MESSAGE` (a host whose window lapsed) ends the wait only
  // when it comes from the host this device scanned: during a pairing window the
  // daemon dials every discovered *unpaired* peer, so from any other device it is
  // the ordinary reply, and matching it unscoped would fail pairing a third
  // device into an existing pair. A typed code names no host, so it never
  // matches. See `isPairingWindowRejection`.
  useEffect(() => {
    if (joinerPhase !== 'waiting' || !syncError) return
    const proofRejected = syncError.includes(PAIRING_PROOF_REQUIRED_MESSAGE)
    const hostStoppedPairing =
      syncError.includes(PEER_NOT_PAIRED_MESSAGE) &&
      syncErrorPeerId === scannedPeerRef.current?.device_id
    if (!proofRejected && !hostStoppedPairing) return
    setJoinerPhase('entry')
    setWaitCountdown(null)
    setWords(['', '', '', ''])
    // The words are gone, so the scan they came from goes too (see the open effect).
    scannedPeerRef.current = null
    setError(t(proofRejected ? 'pairing.proofRejectedError' : 'pairing.hostStoppedPairingError'))
    if (proofRejected) announce(t('announce.pairingProofRejected'))
  }, [syncError, syncErrorPeerId, joinerPhase, t])

  // Bound the wait by the same pending-pairing TTL the host countdown uses
  // (`PAIRING_TIMEOUT_SECONDS`), ticking once a second.
  // `open &&` because this component is mounted unconditionally: a parent that
  // sets `open={false}` directly bypasses `handleCancel` and leaves
  // `joinerPhase` at `'waiting'`, so without the gate the tick keeps running on
  // a closed dialog and later announces a timeout to a screen reader.
  const waitCountdownActive =
    open && joinerPhase === 'waiting' && waitCountdown !== null && waitCountdown > 0
  useEffect(() => {
    if (!waitCountdownActive) return
    const interval = setInterval(() => {
      setWaitCountdown((prev) => {
        if (prev === null || prev <= 1) {
          clearInterval(interval)
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(interval)
  }, [waitCountdownActive])

  // Timeout: the TTL elapsed with neither success nor a rejection observed.
  useEffect(() => {
    if (joinerPhase !== 'waiting' || waitCountdown !== 0) return
    // oxlint-disable-next-line react/set-state-in-effect -- returns the joiner to entry once the interval-driven wait countdown reaches zero; the phase tracks a timer, not a render-time value; see #4407
    setJoinerPhase('entry')
    setWords(['', '', '', ''])
    scannedPeerRef.current = null
    setError(t('pairing.waitTimedOut'))
    announce(t('announce.pairingWaitTimedOut'))
  }, [joinerPhase, waitCountdown, t])

  // Focus first word input once the joiner's entry form is rendered.
  useEffect(() => {
    if (open && role === 'joiner' && !loading) {
      const inputs = getWordInputs()
      inputs[0]?.focus()
    }
  }, [open, role, loading, getWordInputs])

  // A QR's text, scanned or pasted as a pairing code.
  const applyPairingCode = useCallback((data: string) => {
    // QR data may be JSON with a passphrase field or a plain passphrase string
    let passphrase = data
    scannedPeerRef.current = null
    try {
      const obj = JSON.parse(data)
      if (obj && typeof obj.passphrase === 'string') {
        passphrase = obj.passphrase
      }
      // The v2 fields, read structurally rather than off the version tag, which
      // would reject a payload from a device one release ahead. A payload
      // missing any of the three (a v1 code, or a host with no bound endpoint)
      // leaves the candidate null and the pair falls back to mDNS.
      //
      // Nothing here is validated beyond its JSON type: the backend refuses the
      // strings it cannot dial (`ScannedPeerCandidate::into_discovered`), and a
      // second, weaker copy of that check here would only drift.
      if (
        obj &&
        typeof obj.device_id === 'string' &&
        typeof obj.endpoint_id === 'string' &&
        Array.isArray(obj.addrs) &&
        obj.addrs.every((a: unknown) => typeof a === 'string')
      ) {
        scannedPeerRef.current = {
          device_id: obj.device_id,
          endpoint_id: obj.endpoint_id,
          addrs: obj.addrs,
        }
      }
    } catch {
      // Not JSON — use raw text as passphrase
    }

    const parts = passphrase.trim().toLowerCase().split(/\s+/)
    const newWords: [string, string, string, string] = [
      parts[0] ?? '',
      parts[1] ?? '',
      parts[2] ?? '',
      parts[3] ?? '',
    ]
    setWords(newWords)
    setEntryMode('manual') // Switch back so user can verify before confirming
  }, [])

  // Paste support — when pasting multi-word text, split and distribute across inputs
  const handleWordChange = useCallback(
    (index: number, value: string) => {
      // A pairing code is the QR's JSON, which a passphrase never starts with.
      if (value.trim().startsWith('{')) {
        applyPairingCode(value.trim())
        return
      }
      const trimmed = value.trim().toLowerCase()
      const parts = trimmed.split(/\s+/)

      if (parts.length > 1) {
        // Paste detected: distribute words across inputs starting at index
        setWords((prev) => {
          const next = [...prev] as [string, string, string, string]
          for (let i = 0; i < parts.length && index + i < 4; i++) {
            next[index + i] = parts[i] ?? ''
          }
          return next
        })
        // Focus the next empty input after the distributed words
        const nextEmpty = Math.min(index + parts.length, 3)
        if (pendingFocusRef.current !== null) {
          window.clearTimeout(pendingFocusRef.current)
        }
        pendingFocusRef.current = window.setTimeout(() => {
          pendingFocusRef.current = null
          const inputs = getWordInputs()
          inputs[nextEmpty]?.focus()
        }, 0)
      } else {
        setWords((prev) => {
          const next = [...prev] as [string, string, string, string]
          next[index] = trimmed
          return next
        })
      }
    },
    [applyPairingCode, getWordInputs],
  )

  // Confirm pairing with the entered passphrase. `confirm_pairing` only arms
  // this device's local pairing proof; it does NOT validate the passphrase
  // against the other device. A typo (or a stale/expired code) reaches this same
  // `onSuccess` as cleanly as a correct entry; the mismatch is only discoverable
  // later, on the wire. So `onSuccess` must NOT claim success or close the
  // dialog: it enters the WAITING phase (see the polling/failure/timeout effects
  // above), which resolves once the actual outcome is observable. Joiner-only.
  const { execute: executePair } = useIpcCommand<{ passphrase: string }, void>({
    call: async ({ passphrase }) => {
      // `confirm_pairing` arms this device's DB-side pending-pairing marker, so
      // from here on a Cancel has something real to tear down. Set BEFORE the
      // call is dispatched, not after it resolves, like the host arm in
      // `initHost`: a close between dispatch and reply would otherwise see the
      // ref false, tear nothing down, and let the arm land behind it.
      backendArmedRef.current = true
      await pairingMutations.confirm(passphrase, scannedPeerRef.current)
      syncSetState('idle')
      // Take the "peers we already had" baseline HERE, from an authoritative
      // read at the moment the proof is armed, not from the `peers` React state:
      // that state is seconds stale and EMPTY whenever its load failed, and an
      // empty baseline turns this device's existing peers into a false "paired
      // successfully" on the first poll.
      //
      // A failure here must not fail the pairing: the local proof is already
      // armed, and only an explicit user Cancel un-arms it. The wait proceeds
      // with an explicitly UNKNOWN baseline (see the ref's comment).
      try {
        const snapshot = unwrap(await commands.listPeerRefs())
        baselinePeersRef.current = byPeerId(snapshot)
      } catch {
        baselinePeersRef.current = null
      }
    },
    module: 'PairingDialog',
    errorLogMessage: 'Pairing failed',
    onSuccess: () => {
      // The peer baseline is snapshotted in `call` above. Open a new wait id:
      // every poll result stamped with an older id (including the whole of the
      // previous attempt's, which `usePollingQuery` still holds in `data`) is
      // now unusable as evidence for this attempt. Bumped here rather than in
      // `call` so the id advances exactly once per wait that actually starts.
      waitSessionRef.current += 1
      setWaitCountdown(PAIRING_TIMEOUT_SECONDS)
      setDialTarget(parseDialTarget(scannedPeerRef.current?.addrs[0]))
      setJoinerPhase('waiting')
      announce(t('announce.pairingWaiting'))
    },
    onError: (err) => {
      setError(t('pairing.pairFailed', { message: formatErrorForDisplay(err) }))
    },
  })

  const handlePair = useCallback(async () => {
    const passphrase = words.join(' ').trim()
    if (!passphrase || words.some((w) => w === '')) return

    setPairLoading(true)
    setError(null)
    await executePair({ passphrase })
    setPairLoading(false)
  }, [words, executePair])

  // Space auto-advance and Enter-to-submit (uses DOM queries for focus)
  const handleWordKeyDown = useCallback(
    (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === ' ') {
        e.preventDefault()
        if (index < 3) {
          const inputs = getWordInputs()
          inputs[index + 1]?.focus()
        }
      } else if (e.key === 'Enter') {
        e.preventDefault()
        // `executePair` consumes its own rejection (useIpcCommand), so this
        // cannot reject.
        void handlePair()
      }
    },
    [handlePair, getWordInputs],
  )

  // Handle QR scan result: parse passphrase and auto-fill word inputs
  const handleQrScan = useCallback(
    (data: string) => {
      applyPairingCode(data)
      notify.success(t('pairing.qrScannedMessage'))
    },
    [applyPairingCode, t],
  )

  // Resets role/session-scoped local state back to a clean shape when the dialog
  // is closed via `handleCancel`. (The `open` effect performs the equivalent
  // reset, plus re-starting a fresh host session, the next time the dialog
  // opens.)
  const resetRoleState = useCallback(() => {
    setRole('host')
    setPairingInfo(null)
    setWords(['', '', '', ''])
    setPeers([])
    setError(null)
    setCountdown(null)
    setEntryMode('manual')
    setJoinerPhase('entry')
    setWaitCountdown(null)
    scannedPeerRef.current = null
  }, [])

  // Explicit-Cancel's own cancelPairing call. A failure notifies instead of
  // being swallowed into a silent log: the marker would stay armed for its full
  // TTL while the user believes it is cancelled.
  //
  // `backendArmedRef` is deliberately only cleared in `onSuccess`: the ref means
  // "something is armed on the backend", so if the DELETE never landed it still
  // is. Leaving it armed on failure hands the retry to the close/unmount cleanup
  // effect above, which `handleCancel`'s `onOpenChange(false)` triggers: a no-op
  // if this call succeeded, one retry if not. `cancel_pairing_inner`'s clear is a
  // plain idempotent DELETE, so the two calls can never disagree.
  const { execute: executeCancelPairingExplicit } = useIpcCommand<void, void>({
    call: () => pairingMutations.cancel(),
    module: 'PairingDialog',
    errorLogMessage: 'Failed to cancel pairing',
    onSuccess: () => {
      backendArmedRef.current = false
    },
    onError: () => {
      notify.error(t('pairing.cancelFailed'))
    },
  })

  const handleCancel = useCallback(async () => {
    // Tear down whatever this device has armed on the backend — the host's QR
    // session, or the joiner's pending-pairing marker armed by
    // `confirm_pairing`. Gated on `backendArmedRef` so a Cancel with nothing
    // armed (e.g. the joiner's entry form, before Pair) stays a pure UI act.
    //
    // Dispatched here, but the close below does not wait for it: the clear is
    // queued behind any arm still in flight, so awaiting it would make Cancel
    // hostage to a backend round-trip that may be slow or wedged. Not awaiting
    // costs nothing: `backendArmedRef` clears only once a clear has SUCCEEDED, so
    // the close/unmount cleanup that this `onOpenChange(false)` triggers enqueues
    // its own clear behind this one, a redundant idempotent DELETE when this one
    // succeeded and the retry when it did not.
    const clear = backendArmedRef.current ? executeCancelPairingExplicit() : null
    resetRoleState()
    onOpenChange(false)
    // Return focus to trigger element
    triggerRef?.current?.focus()
    if (clear) await clear
  }, [onOpenChange, triggerRef, resetRoleState, executeCancelPairingExplicit])

  // Switching to the joiner path is what DECLARES the joiner role. It cancels the
  // host's own session first (`cancelPairing` clears both the backend's
  // in-memory `pairing_state` slot and the DB-side pending-pairing marker that
  // slot was advertising; see sync_cmds.rs `cancel_pairing_inner`) so this device
  // stops offering a code it is no longer showing, on the wire as well as on
  // screen, and is never host and joiner at once.
  const handleSwitchToJoiner = useCallback(async () => {
    // Goes through the explicit executor, which clears `backendArmedRef` in its
    // `onSuccess` and nowhere else: clearing it before the await would record a
    // teardown that had not happened and might still fail. Leaving it armed on
    // failure hands the retry to the close/unmount cleanup.
    if (backendArmedRef.current) {
      await executeCancelPairingExplicit()
    }
    setPairingInfo(null)
    setCountdown(null)
    scannedPeerRef.current = null
    setWords(['', '', '', ''])
    setEntryMode('manual')
    setError(null)
    setJoinerPhase('entry')
    setWaitCountdown(null)
    await initJoiner()
  }, [executeCancelPairingExplicit, initJoiner])

  // Reversible: switching back to the host path re-initialises a fresh
  // host session (this device had none while it was a joiner).
  const handleSwitchToHost = useCallback(async () => {
    scannedPeerRef.current = null
    setWords(['', '', '', ''])
    setEntryMode('manual')
    setJoinerPhase('entry')
    setWaitCountdown(null)
    await initHost()
  }, [initHost])

  // Unpair a peer device.
  const { execute: executeUnpair } = useIpcCommand<{ peerId: string }, void>({
    call: ({ peerId }) =>
      commands.deletePeerRef(peerId).then((r) => {
        unwrap(r)
      }),
    module: 'PairingDialog',
    errorLogMessage: 'Failed to unpair device',
    onSuccess: (_result, { peerId }) => {
      setPeers((prev) => {
        const next = prev.filter((p) => p.peer_id !== peerId)
        // Mirror the removal into the shared store so the sidebar dot flips back
        // to "no peers" the moment the last device unpairs.
        useSyncStore.getState().setPeers(next.map(mapPeerRefToInfo))
        return next
      })
      setUnpairPeerId(null)
    },
    onError: (err) => {
      setError(
        t('pairing.unpairFailed', {
          message: formatErrorForDisplay(err),
        }),
      )
    },
  })

  const handleUnpair = useCallback(
    async (peerId: string) => {
      await executeUnpair({ peerId })
    },
    [executeUnpair],
  )

  // `isExpired` is derived up with the countdown timer above; the
  // live-pairing-window flag needs it there.
  const countdownDisplay = formatCountdown(countdown)

  // Same `m:ss` formatting for the joiner's post-confirm wait.
  const waitCountdownDisplay = formatCountdown(waitCountdown)

  // Move focus to Retry button when error or expiry occurs
  useEffect(() => {
    if ((error || isExpired) && retryBtnRef.current) {
      retryBtnRef.current.focus()
    }
  }, [error, isExpired])

  // When the user attempts to close the dialog (Esc, X button, or
  // backdrop click) while a pairing handshake is mid-flight, show a
  // confirmation guard so they don't accidentally abort the in-progress
  // mTLS exchange. Direct prop changes from the parent still close the
  // dialog (intentional escape hatch).
  const handleAttemptClose = useCallback(() => {
    // The WAITING phase is a real in-flight handshake from the backend's point of
    // view (a pending pairing marker is armed) even though `pairLoading` has
    // settled, so it is guarded like a pending pair. So is the host's live QR, the
    // same situation from the other end: closing it disarms the window, and a
    // joiner mid-attempt then fails the responder's proof check with nothing on
    // this device to say why. An expired window has nothing left to lose, so it
    // closes without ceremony.
    //
    // The gate keys on the passphrase being rendered (`hostWindowShowing`), not
    // on `backendArmedRef`, which is armed from the moment `start_pairing` is
    // dispatched: an Esc during the opening skeleton, or after a failed
    // `start_pairing`, would otherwise pop "Cancel pairing?" over a dialog that
    // never showed a passphrase. The close still disarms the backend via
    // `handleCancel`, which is keyed on the ref because that arm may be real.
    if (pairLoading || joinerPhase === 'waiting' || hostWindowShowing) {
      setConfirmCloseOpen(true)
      return
    }
    // Awaits only `executeCancelPairingExplicit`, which consumes its own
    // rejection (useIpcCommand), so this cannot reject.
    void handleCancel()
  }, [pairLoading, joinerPhase, hostWindowShowing, handleCancel])

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title } = parts
  // The mobile bottom-sheet path uses the Sheet body primitive so padding/scroll
  // behaviour comes from the Sheet scaffolding rather than Dialog's.
  const Body = parts.isMobile ? SheetBody : DialogBody

  if (!open) return null

  return (
    <>
      <Root
        open={open}
        onOpenChange={(o) => {
          if (!o) handleAttemptClose()
        }}
      >
        <Content
          className="pairing-dialog gap-0"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            if (triggerRef?.current) {
              e.preventDefault()
              triggerRef.current.focus()
            }
          }}
        >
          {/* Header */}
          <Header className="text-left mb-4">
            <Title>{t('pairing.dialogTitle')}</Title>
          </Header>

          <Body>
            <div ref={dialogRef}>
              {/* The OS is dropping this app's packets. Rendered ABOVE the error
                  banner because it explains failures the banner cannot: while
                  this is showing, every pairing symptom downstream has it as its
                  cause. Not dismissible and not a toast — it is a live
                  condition, and it clears itself when the daemon reports the
                  block lifted. */}
              {osNetworkBlock.blocked && (
                <div
                  className="pairing-network-blocked mb-4"
                  role="alert"
                  aria-live="assertive"
                  data-testid="pairing-network-blocked"
                >
                  {/* The daemon names an i18n KEY, never a sentence, which would
                      be English in every locale. `blocked` narrows the union, so
                      `reasonKey` is a `string` here. */}
                  <p className="text-sm text-destructive">{t(osNetworkBlock.reasonKey)}</p>
                </div>
              )}

              {/* Error message with Retry button */}
              {error && (
                <div
                  className="pairing-error flex items-center gap-2 mb-4"
                  role="alert"
                  aria-live="polite"
                >
                  <p className="text-sm text-destructive flex-1">{error}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    ref={retryBtnRef}
                    onClick={handleRetry}
                    className="pairing-retry-btn shrink-0"
                  >
                    {t('pairing.retryButton')}
                  </Button>
                </div>
              )}

              {/* Loading state — QR-shaped square placeholder + entry-row
                  placeholders, mirroring the PairingQrDisplay +
                  PairingEntryForm layout that replaces it. */}
              {loading && (
                <div className="pairing-loading flex flex-col items-center gap-3 py-6">
                  <span className="text-sm text-muted-foreground">
                    {t('pairing.startingMessage')}
                  </span>
                  <LoadingSkeleton
                    count={1}
                    height="h-40"
                    className="w-40"
                    ariaLabel={t('pairing.startingMessage')}
                  />
                  <LoadingSkeleton count={2} height="h-10" loading={false} className="w-full" />
                </div>
              )}

              {!loading && (
                <>
                  {role === 'host' && (
                    <>
                      {/* QR + Passphrase display — host only. Gated on `pairingInfo`
                          because it has nothing to render without a session. */}
                      {pairingInfo && (
                        <PairingQrDisplay
                          qrSvg={pairingInfo.qr_svg}
                          passphrase={pairingInfo.passphrase}
                          pairingCode={pairingInfo.pairing_code}
                          countdownDisplay={countdownDisplay}
                          countdown={countdown}
                          isExpired={isExpired}
                          error={error}
                          onRetry={handleRetry}
                          retryBtnRef={retryBtnRef}
                        />
                      )}

                      {/* The affordance that switches to the joiner path, which
                          DECLARES the joiner role — see `handleSwitchToJoiner`.
                          Deliberately NOT gated on `pairingInfo`: it must stay
                          reachable even when the host session failed to start, so
                          a user can always get to the joiner path. */}
                      <Button
                        variant="link"
                        size="sm"
                        className="pairing-switch-to-joiner-btn self-start px-0 h-auto"
                        onClick={() => void handleSwitchToJoiner()}
                      >
                        {t('pairing.switchToJoinerLink')}
                      </Button>
                    </>
                  )}

                  {/* Joiner: passphrase entry, plus the affordance that switches
                      back to the host path (see `handleSwitchToHost`). Replaced
                      once the local proof is armed by the WAITING phase: there is
                      nothing left to type, and switching roles mid-wait would
                      abandon the pending marker without going through the close
                      guard. The waiting state is honest: this device cannot yet
                      know whether its proof matches the peer's; see the
                      polling/failure/timeout effects above. */}
                  {role === 'joiner' &&
                    (joinerPhase === 'entry' ? (
                      <>
                        <Button
                          variant="link"
                          size="sm"
                          className="pairing-switch-to-host-btn self-start px-0 h-auto"
                          onClick={() => void handleSwitchToHost()}
                        >
                          {t('pairing.switchToHostLink')}
                        </Button>
                        <PairingEntryForm
                          words={words}
                          entryMode={entryMode}
                          onEntryModeChange={setEntryMode}
                          onWordChange={handleWordChange}
                          onWordKeyDown={handleWordKeyDown}
                          onQrScan={handleQrScan}
                          onCancel={() => void handleCancel()}
                          onPair={() => void handlePair()}
                          pairLoading={pairLoading}
                          isExpired={false}
                        />
                      </>
                    ) : (
                      <PairingWaitingState
                        waitCountdownDisplay={waitCountdownDisplay}
                        waitCountdown={waitCountdown}
                        // Silence is all a dropped dial leaves to observe, so past
                        // two dial budgets the wait says what to try. Derived from
                        // the countdown, so a new wait starts without it.
                        noAnswerHint={
                          outlastedDial(waitCountdown) && (
                            <span data-testid="pairing-no-answer-hint">
                              {t('pairing.noAnswerHint')}
                              {dialTarget && (
                                <span className="mt-2 block">
                                  {t('pairing.noAnswerTrying', { address: dialTarget.address })}{' '}
                                  {t('pairing.noAnswerFirewallPort', { port: dialTarget.port })}
                                </span>
                              )}
                            </span>
                          )
                        }
                        // A scan names the host's key, which is all a relayed dial needs.
                        noAnswerAction={<InternetFallbackOffer scanned={dialTarget !== null} />}
                        onCancel={() => void handleCancel()}
                      />
                    ))}

                  {/* Paired Devices */}
                  <PairingPeersList peers={peers} onUnpair={(peerId) => setUnpairPeerId(peerId)} />
                </>
              )}

              {/* Status message for screen readers */}
              <div aria-live="polite" className="sr-only">
                {loading && t('pairing.startingMessage')}
                {pairLoading && t('pairing.inProgress')}
                {error}
              </div>
            </div>
          </Body>
        </Content>
      </Root>

      {/* The shared UnpairConfirmDialog */}
      <UnpairConfirmDialog
        open={!!unpairPeerId}
        onOpenChange={(o) => {
          if (!o) setUnpairPeerId(null)
        }}
        onConfirm={() => {
          // `executeUnpair` consumes its own rejection; nothing to await.
          if (unpairPeerId) void handleUnpair(unpairPeerId)
        }}
        className="pairing-unpair-confirm"
      />

      {/* Mid-pair close guard. Cancelling a pairing in flight is destructive
          (the in-flight handshake is dropped). ConfirmDialog auto-closes via
          onOpenChange(false) on confirm-handler success. */}
      <ConfirmDialog
        open={confirmCloseOpen}
        onOpenChange={setConfirmCloseOpen}
        titleKey="pairing.confirmCloseTitle"
        descriptionKey="pairing.confirmCloseDescription"
        cancelKey="pairing.confirmCloseKeep"
        confirmKey="pairing.confirmCloseAction"
        variant="destructive"
        onConfirm={handleCancel}
        className="pairing-close-confirm"
      />
    </>
  )
}
