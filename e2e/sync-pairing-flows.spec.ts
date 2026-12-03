import {
  activeAlertDialog,
  activeDialog,
  activePopover,
  clearConsoleErrors,
  expect,
  getInvokeCalls,
  installIpcRecorder,
  pairOnePeer,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E — sync pairing: completed pairing, failure/expiry, and the
 * no-peers → pairing entry point (#2704).
 *
 * `e2e/sync-ui.spec.ts:61-113` only ever asserts the PairingDialog opens,
 * shows the QR/passphrase, has 4 word inputs, and closes — it never
 * completes a pairing, never exercises failure/expiry, and never touches
 * unpair/rename/manual-address.
 *
 * ## The peer surface is stateful now (#3469)
 *
 * This header used to record the peer surface as STATELESS — `list_peer_refs:
 * () => []` with no backing store, `confirm_pairing: returnUndefined, // no-op
 * — never adds a peer` — and concluded that a `PeerListItem` row could never
 * render, so "a peer appears in the device list" was unassertable here. That
 * is no longer true: `src/lib/tauri-mock/seed.ts` now owns a real `peerRefs`
 * Map (reseeded like `blocks`/`properties`), and `handlers/sync.ts` reads and
 * writes it.
 *
 * What the mock models, precisely:
 *
 * ```
 * list_peer_refs: reads the peerRefs store, and advances a pending reveal
 * delete_peer_ref: removes from that same store
 * confirm_pairing: arms a pending reveal — adds NO peer synchronously
 * update_peer_name / set_peer_address: write the row (#5057)
 * ```
 *
 * The reveal timing is the load-bearing part, and it is COUNTED IN READS,
 * not scheduled on a timer (a `setTimeout` would desync from the
 * `page.clock` this file's tests install). A `confirm_pairing` arms a
 * three-read countdown; the peer materializes on the third subsequent
 * `list_peer_refs`. The first two are the joiner's own pre-tick reads —
 * `PairingDialog`'s authoritative baseline snapshot (taken inside
 * `executePair`'s `call`, right after `confirm_pairing` resolves) and
 * `usePollingQuery`'s immediate fetch when polling is enabled — and BOTH
 * must come back empty, or the flow breaks: a peer in the baseline can
 * never read as "new", so the wait would deadlock for the full 5-minute
 * TTL; a peer in the immediate fetch would resolve the wait in the frame it
 * opened, which is the pre-#3469 false success wearing a poll's clothes.
 * The peer therefore appears on the first real 2s poll tick.
 *
 * What the mock still does NOT model: a WRONG passphrase. There is no peer
 * transport in a single-process browser mock for a proof comparison to fail
 * against, so every input reaches the same success path. Rejection is
 * covered at the unit layer (`PairingDialog.test.tsx`, via the
 * `useSyncStore` error signal); what this file drives is the joiner's
 * confirm → honest wait → success resolution, end to end, including the
 * `PeerListItem` row that now really does render afterwards.
 */

async function openSyncSettings(page: import('@playwright/test').Page) {
  await waitForBoot(page)
  await showSyncPanel(page)
}

/** Settings › Sync & Devices, without the reload `waitForBoot` does (which re-seeds the mock). */
async function showSyncPanel(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.getByRole('tab', { name: /Sync.*Devices/i }).click()
  await expect(page.locator('[data-testid="settings-panel-sync"]')).toBeVisible()
}

/**
 * `beforeOpen` runs after the Sync settings panel is up but before the
 * dialog opens — the only safe window to install `page.clock`, since the
 * seed data's `today` must already be computed from real time (see the
 * expiry test) while every interval the dialog itself creates still has to
 * land on the fake clock.
 */
async function openPairNewDevice(
  page: import('@playwright/test').Page,
  beforeOpen?: () => Promise<void>,
) {
  await openSyncSettings(page)
  await beforeOpen?.()
  await page.getByRole('button', { name: /pair new device/i }).click()
  const dialog = activeDialog(page)
  await expect(dialog.getByText('Pair device')).toBeVisible()
  return dialog
}

/**
 * #3463: the dialog now opens directly on the host path (this device's own
 * code) — no upfront chooser question. Pairing is still asymmetric — one
 * device shows a code, the other enters it — and the old symmetric UI (both
 * at once) is why two-device pairing could never succeed. That exclusivity
 * is now enforced by switching roles via this affordance instead of an
 * upfront choice: choosing "Have a code from the other device?" cancels the
 * host's own session and declares the joiner role. Every joiner-path test
 * therefore has to make that switch explicitly, exactly as a user does.
 */
async function chooseJoinerRole(dialog: ReturnType<typeof activeDialog>) {
  await dialog.getByRole('button', { name: /have a code from the other device/i }).click()
}

async function fillPassphrase(
  dialog: ReturnType<typeof activeDialog>,
  words: [string, string, string, string],
) {
  const wordInputs = dialog.locator('input[aria-label*="Passphrase word"]')
  await expect(wordInputs).toHaveCount(4)
  // `words.entries()` rather than an index loop: indexing the 4-tuple with a
  // `number` widens each element to `string | undefined` under
  // `noUncheckedIndexedAccess`, while `entries()` keeps the tuple's element
  // type. Same four iterations, no cast.
  for (const [i, word] of words.entries()) {
    await wordInputs.nth(i).fill(word)
  }
}

test.describe.configure({ mode: 'serial' })

test.describe('Sync pairing flows @sync', () => {
  // #3469 — this test used to end `await expect(activeDialog(page))
  // .toHaveCount(0)`: submit the passphrase, dialog closes. That assertion
  // WAS the bug. `confirm_pairing` only arms this device's local proof; it
  // cannot tell a correct passphrase from a typo, because the mismatch is
  // only discoverable later, on the wire. A dialog that closes there has
  // claimed an outcome it has no evidence for. The contract now is the
  // opposite: the dialog STAYS OPEN in a waiting state, and closes only when
  // a peer that was absent at confirm time actually shows up.
  test('entering a passphrase submits confirm_pairing and holds the honest waiting state until a peer actually appears', async ({
    page,
  }) => {
    // The fake clock makes "still waiting" an assertion about elapsed time
    // rather than a race: while it is frozen, the joiner's 2s
    // `list_peer_refs` poll cannot tick, so the only reads that can have
    // happened are the two the mock deliberately keeps peer-free.
    const dialog = await openPairNewDevice(page, () => page.clock.install())
    await chooseJoinerRole(dialog)
    // Install AFTER boot — `installIpcRecorder` wraps
    // `window.__TAURI_INTERNALS__.invoke`, which the mock only installs
    // once the app has navigated/booted (helpers.ts:584-600); calling it
    // pre-navigation is a silent no-op.
    await installIpcRecorder(page)

    // Mock's start_pairing always returns this passphrase.
    await fillPassphrase(dialog, ['alpha', 'bravo', 'charlie', 'delta'])
    await dialog.getByRole('button', { name: 'Pair', exact: true }).click()

    const calls = await getInvokeCalls(page, 'confirm_pairing')
    expect(calls.at(-1)?.['passphrase']).toBe('alpha bravo charlie delta')

    // The waiting state, not a success claim.
    const waiting = dialog.getByTestId('pairing-waiting-state')
    await expect(waiting).toBeVisible()
    await expect(waiting.getByText('Waiting for the other device…')).toBeVisible()
    await expect(
      waiting.getByText('Keep Agaric open on both devices until they connect.'),
    ).toBeVisible()

    // ...and it PERSISTS. Both of the joiner's pre-tick reads have already
    // resolved by now (the baseline snapshot and the poll's immediate
    // fetch — neither is timer-driven, so the frozen clock does not hold
    // them back), and neither produced a peer. Nothing further can happen
    // until time moves, so a dialog still open here is open on purpose.
    await expect(activeDialog(page)).toHaveCount(1)
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)

    // One poll interval (PAIRING_PEER_POLL_INTERVAL_MS = 2000 in
    // PairingDialog.tsx) later, the mock materializes the pinned peer on
    // the third read and the wait resolves — for the first time with actual
    // evidence behind it.
    await page.clock.runFor(2000)

    await expect(
      page.locator('[data-sonner-toast]').getByText('Device paired successfully'),
    ).toBeVisible()
    await expect(activeDialog(page)).toHaveCount(0)

    // The peer is real mock state now, not a toast: closing the dialog
    // re-runs DeviceManagement's `loadData` (DeviceManagement.tsx:225-231)
    // and the row renders in the Sync settings device list — the "peer
    // appears in the device list" assertion this file's header used to
    // record as structurally unreachable.
    // Scoped to the row's own name element: an unscoped text match also
    // hits the "Paired devices (1)" section heading.
    await expect(page.locator('[data-testid="settings-panel-sync"] .device-peer-name')).toHaveText(
      'Paired Device',
    )
  })

  // A VPN or firewall that drops the joiner's dial leaves it nothing but
  // silence, so past two dial budgets the wait says what to try. The mock's
  // `confirm_pairing` arms a peer reveal for the first poll; answering it here
  // instead, without reaching the mock, is a dial that never gets through.
  test('a wait nothing answers says what to try once it outlasts the dial', async ({ page }) => {
    const dialog = await openPairNewDevice(page, () => page.clock.install())
    // An installed clock still runs in real time; paused, the countdown moves only by `runFor`.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await chooseJoinerRole(dialog)
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = (cmd, ...rest) =>
        cmd === 'confirm_pairing' ? Promise.resolve(null) : invoke(cmd, ...rest)
    })

    await fillPassphrase(dialog, ['alpha', 'bravo', 'charlie', 'delta'])
    await dialog.getByRole('button', { name: 'Pair', exact: true }).click()
    const waiting = dialog.getByTestId('pairing-waiting-state')
    await expect(waiting).toBeVisible()
    const hint = dialog.getByTestId('pairing-no-answer-hint')
    await expect(hint).toHaveCount(0)

    await page.clock.runFor(21_000)

    await expect(hint).toHaveText(
      'Still no answer from the other device. A VPN or firewall on either device may be blocking the connection. Try it the other way round: cancel, open pairing again on this device, and enter the code it shows on the other one.',
    )
    await expect(waiting).toBeVisible()
  })

  test.describe('confirm_pairing failure', () => {
    test.afterEach(async ({ page }) => {
      await page.evaluate(() => {
        ;(window as unknown as { __clearMockErrors?: () => void }).__clearMockErrors?.()
      })
      // The injected failure flows through logger.error → console.error;
      // documented opt-out (helpers.ts:39-42, mirrors error-scenarios.spec.ts).
      clearConsoleErrors(page)
    })

    test('shows the error banner with a focused retry button, and retry re-initializes the session', async ({
      page,
    }) => {
      const dialog = await openPairNewDevice(page)
      await chooseJoinerRole(dialog)

      await page.evaluate(() => {
        ;(
          window as unknown as {
            __injectMockError?: (cmd: string, msg: string) => void
          }
        ).__injectMockError?.('confirm_pairing', 'Handshake failed')
      })

      await fillPassphrase(dialog, ['alpha', 'bravo', 'charlie', 'delta'])
      await dialog.getByRole('button', { name: 'Pair', exact: true }).click()

      const errorBanner = dialog.locator('.pairing-error')
      await expect(errorBanner).toBeVisible()
      await expect(errorBanner).toContainText('Pairing failed: Handshake failed')

      // #430: focus moves to Retry on error.
      const retryBtn = dialog.locator('.pairing-retry-btn')
      await expect(retryBtn).toBeFocused()

      // Clear the injection and retry. #3463: this used to assert the
      // passphrase text `/alpha/i` became visible again, because retry re-ran
      // an `init()` that called `start_pairing` and re-displayed the generated
      // passphrase. That was the symmetric UI — a joiner has no generated
      // passphrase to display, and re-running `start_pairing` here is exactly
      // the role confusion the fix removes. The role-appropriate observable is
      // that the failure clears and the entry form is usable again.
      await page.evaluate(() => {
        ;(window as unknown as { __clearMockErrors?: () => void }).__clearMockErrors?.()
      })
      await retryBtn.click()
      await expect(errorBanner).toHaveCount(0)
      const wordInputs = dialog.locator('input[aria-label*="Passphrase word"]')
      await expect(wordInputs).toHaveCount(4)
      await expect(wordInputs.first()).toBeEnabled()
    })
  })

  test('pairing session expiry on the host path shows "Session expired" and offers retry', async ({
    page,
  }) => {
    // #3463: this test used to assert a countdown AND the passphrase word
    // inputs on one screen. That screen no longer exists, and its absence is
    // the fix: the countdown belongs to the host (it owns the session being
    // timed) and the word inputs belong to the joiner (it has no session), so
    // asserting both together was asserting the symmetric UI that made pairing
    // impossible. Rescoped to the host path, where the countdown actually lives
    // (`PairingQrDisplay`). The joiner has no local session to expire; what a
    // joiner experiences when the host's code lapses is a wire-level rejection,
    // not a local countdown, and is not covered here.
    await waitForBoot(page)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await page.getByRole('tab', { name: /Sync.*Devices/i }).click()
    await expect(page.locator('[data-testid="settings-panel-sync"]')).toBeVisible()

    // Install the fake clock AFTER boot (seed data's `today` is already
    // computed from real time by then) so only the countdown's own
    // `setInterval` is affected.
    await page.clock.install()

    await page.getByRole('button', { name: /pair new device/i }).click()
    const dialog = activeDialog(page)
    await expect(dialog.getByText('Pair device')).toBeVisible()
    // #3463: the dialog opens directly on the host path — no chooser click
    // needed before the countdown appears.
    await expect(dialog.locator('.pairing-countdown')).toContainText('5:00')

    // PAIRING_TIMEOUT_SECONDS is 300 (PairingDialog.tsx); run past it.
    // `runFor` (not `fastForward`) is required: the countdown decrements
    // via a 1000ms `setInterval` tick-by-tick, and `fastForward` only fires
    // a given due timer AT MOST ONCE (it "jumps" time, simulating a laptop
    // reopened later) -- under it the interval fires exactly once and the
    // countdown only drops by one second. `runFor` replays every due tick,
    // matching real elapsed time.
    await page.clock.runFor('05:01')

    await expect(dialog.locator('.pairing-expired').getByText('Session expired')).toBeVisible()
    await expect(dialog.locator('.pairing-retry-expired-btn')).toBeVisible()
  })

  test('Sync button with no paired devices opens NoPeersDialog and its CTA opens the pairing dialog', async ({
    page,
  }) => {
    await waitForBoot(page)

    // The `peerRefs` store starts empty on every fresh page and only ever
    // gains a row via `confirm_pairing` (see file header), which this test
    // never performs — so the sidebar Sync click guard (App.tsx:329-348)
    // still opens NoPeersDialog rather than silently syncing.
    const syncBtn = page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Sync', exact: true })
    await expect(syncBtn).toBeEnabled()
    await syncBtn.click()

    const dialog = activeAlertDialog(page)
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('no-peers-dialog')).toBeVisible()
    await expect(dialog.getByText('No devices paired')).toBeVisible()

    await page.getByTestId('no-peers-dialog-pair').click()

    // #6520 — the CTA is the pairing itself: the QR and four words, no further click.
    await expect(dialog).toHaveCount(0)
    const pairing = activeDialog(page)
    await expect(pairing.getByText('Pair device')).toBeVisible()
    await expect(pairing.getByText(/alpha/i)).toBeVisible()
  })

  test.describe('peer management', () => {
    interface PeerRow {
      device_name: string | null
      last_address: string | null
    }

    /** The peer rows as the mock backend holds them, not as the device list last rendered them. */
    async function listPeerRows(page: import('@playwright/test').Page): Promise<PeerRow[]> {
      return page.evaluate(async () => {
        const invoke = (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
          }
        ).__TAURI_INTERNALS__.invoke
        const rows = (await invoke('list_peer_refs')) as PeerRow[]
        return rows.map(({ device_name, last_address }) => ({ device_name, last_address }))
      })
    }

    /**
     * Pins one peer the way a completed pairing does in the mock (see the file
     * header) and opens its Sync panel. The pairing UI that produces the row is
     * the first test's subject; these start after it.
     */
    async function pairAndShowOnePeer(page: import('@playwright/test').Page) {
      await waitForBoot(page)
      await pairOnePeer(page)
      await showSyncPanel(page)
      const panel = page.getByTestId('settings-panel-sync')
      await expect(panel.getByText('Paired Device', { exact: true })).toBeVisible()
      return panel
    }

    /** Leave Settings and come back, so the device list re-fetches from the backend. */
    async function reopenSyncPanel(page: import('@playwright/test').Page) {
      await page
        .locator('[data-slot="sidebar"]')
        .getByRole('button', { name: 'Journal', exact: true })
        .click()
      await expect(page.getByTestId('settings-panel-sync')).toHaveCount(0)
      await showSyncPanel(page)
    }

    test('unpairing a peer removes its row', async ({ page }) => {
      const panel = await pairAndShowOnePeer(page)

      await panel.getByRole('button', { name: 'Unpair device Paired Device', exact: true }).click()
      const confirm = activeAlertDialog(page)
      await expect(confirm.getByText('Unpair device?')).toBeVisible()
      await confirm.getByRole('button', { name: 'Yes, unpair', exact: true }).click()

      await expect(activeAlertDialog(page)).toHaveCount(0)
      await expect(panel.getByTestId('device-no-peers')).toBeVisible()
      await expect.poll(() => listPeerRows(page)).toEqual([])

      await reopenSyncPanel(page)
      await expect(page.getByTestId('device-no-peers')).toBeVisible()
    })

    test('renaming a peer persists its local name', async ({ page }) => {
      const panel = await pairAndShowOnePeer(page)

      await panel.getByRole('button', { name: 'Rename device Paired Device', exact: true }).click()
      const dialog = activeDialog(page)
      await dialog.getByRole('textbox', { name: 'Device name', exact: true }).fill('Work laptop')
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()

      await expect(activeDialog(page)).toHaveCount(0)
      await expect(panel.getByText('Work laptop', { exact: true })).toBeVisible()
      await expect
        .poll(async () => (await listPeerRows(page)).map((row) => row.device_name))
        .toEqual(['Work laptop'])

      await reopenSyncPanel(page)
      await expect(
        page.getByTestId('settings-panel-sync').getByText('Work laptop', { exact: true }),
      ).toBeVisible()
    })

    test('setting a manual address persists it on the peer', async ({ page }) => {
      const panel = await pairAndShowOnePeer(page)

      await panel
        .getByRole('button', { name: 'Edit address for Paired Device', exact: true })
        .click()
      const popover = activePopover(page)
      await popover
        .getByRole('textbox', { name: 'Address (host:port)', exact: true })
        .fill('192.168.1.50:7000')
      await popover.getByRole('button', { name: 'Save', exact: true }).click()

      await expect(
        page.locator('[data-sonner-toast]').getByText('Address updated', { exact: true }),
      ).toBeVisible()
      await expect(panel.getByText('192.168.1.50:7000', { exact: true })).toBeVisible()
      await expect
        .poll(async () => (await listPeerRows(page)).map((row) => row.last_address))
        .toEqual(['192.168.1.50:7000'])

      await reopenSyncPanel(page)
      await expect(
        page.getByTestId('settings-panel-sync').getByText('192.168.1.50:7000', { exact: true }),
      ).toBeVisible()
    })
  })
})
