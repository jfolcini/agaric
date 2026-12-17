import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  clearConsoleErrors,
  emitMockEvent,
  expect,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  openPage,
  settleBackend,
  test,
} from './helpers'

/**
 * E2E — Settings → Agent access (MCP) tab. (#2686)
 *
 * The switch, the socket path, the kill switch and the activity feed's
 * empty state; the agents card is `mcp-agents.spec.ts`. Live
 * `mcp:activity` delivery, non-empty feed content, and
 * `SessionRevertControls` are covered end-to-end in
 * `mcp-activity-events.spec.ts`.
 *
 * The mock keeps the switch's state in memory, so `get_mcp_status` reports
 * the last toggle and the gated section stays revealed after `loadStatus()`
 * refetches. It never reports a connection, so "Disconnect all" never
 * renders here.
 */

test.describe('Agent access settings tab @mcp @settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'Agent access' }).click()
    await expect(page.locator('[data-testid="settings-panel-agent"]')).toBeVisible()
  })

  test('the switch reveals the socket path and connections', async ({ page }) => {
    const toggle = page.getByRole('switch', { name: 'Let agents connect' })
    const socket = page.locator('[data-testid="mcp-socket-path"]')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')

    // Off: only the switch (and the agents and activity cards) render.
    await expect(socket).toHaveCount(0)
    await expect(page.getByText('No active connections.')).toHaveCount(0)

    await toggle.click()
    // The vault's socket: the mock's fixed path, or the bridge vault's own.
    await expect(socket).toHaveText(/[/\\]mcp\.sock$/)
    await expect(page.getByText('No active connections.')).toBeVisible()

    // The mock reports 0 active connections, so the kill switch does not render.
    await expect(page.getByRole('button', { name: 'Disconnect all' })).toHaveCount(0)
  })

  test('the switch fires mcp_set_enabled and shows a success toast', async ({ page }) => {
    await installIpcRecorder(page)
    const toggle = page.getByRole('switch', { name: 'Let agents connect' })

    await toggle.click()

    // The IPC call fires with the requested next-state.
    await expect.poll(() => getInvokeCalls(page, 'mcp_set_enabled')).toEqual([{ enabled: true }])

    // Success toast confirms the round trip completed.
    await expect(page.getByText('Agent access enabled')).toBeVisible()

    // The post-toggle `loadStatus()` refetch reads the mock's new state.
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

  test(
    'a failed toggle reverts the optimistic state and shows an error toast',
    { tag: '@mock-only' },
    async ({ page }) => {
      await page.evaluate(() => {
        ;(
          window as unknown as { __injectMockError: (cmd: string, message: string) => void }
        ).__injectMockError('mcp_set_enabled', 'backend exploded')
      })

      const toggle = page.getByRole('switch', { name: 'Let agents connect' })
      await toggle.click()

      await expect(page.getByText('Failed to toggle agent access')).toBeVisible()
      // `revert()` restores the pre-click snapshot (no refetch on the error branch).
      await expect(toggle).toHaveAttribute('aria-checked', 'false')

      // This test deliberately drives the IPC-rejection path, which logs via
      // `logger.error` (console.error) per AGENTS.md's error-path convention
      // — the same documented opt-out error-scenarios.spec.ts uses.
      clearConsoleErrors(page)
    },
  )

  test('activity feed renders the empty state', async ({ page }) => {
    await expect(
      page.getByText('No agent activity yet. When an agent connects, tool calls appear here.'),
    ).toBeVisible()

    // The populated-feed container, the per-entry Undo button, and the
    // session-revert header never render — there is no data to trigger
    // them (see file-header note / #2683). The feed shows with the switch
    // off: its Undo reverts past agent writes after access is turned off.
    await expect(page.locator('[data-testid="mcp-activity-feed"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="mcp-activity-row"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="mcp-activity-session-header"]')).toHaveCount(0)
  })

  // The MCP server does not run behind the bridge, so the spec writes the agent's two
  // edits through the real commands and reports them as the server would.
  test('Revert session undoes every edit of the session once confirmed, and Cancel undoes none', async ({
    page,
  }) => {
    const block = SEED_IDS.BLOCK_GS_3
    const original = (await ipc<{ content: string }>(page, 'get_block', { blockId: block })).content
    const refs: Array<{ device_id: string; seq: number }> = []
    for (const text of ['Agent draft', 'Agent final']) {
      const edited = await ipc<{ op_refs: Array<{ device_id: string; seq: number }> }>(
        page,
        'edit_block',
        { blockId: block, toText: text, baseText: null },
      )
      refs.push(...edited.op_refs)
    }
    await settleBackend(page)
    for (const [i, opRef] of refs.entries()) {
      await emitMockEvent(page, 'mcp:activity', {
        toolName: 'update_block_content',
        summary: `Edited a block in "Getting Started" (${i + 1})`,
        timestamp: new Date(Date.now() + i * 1000).toISOString(),
        actorKind: 'agent',
        agentName: 'claude',
        result: { kind: 'ok' },
        sessionId: 'session-revert',
        opRef,
      })
    }
    const revert = page.getByRole('button', { name: 'Revert this agent session (2 actions)' })
    const confirm = activeAlertDialog(page)

    await revert.click()
    await expect(confirm).toContainText('This will undo 2 agent actions in this session.')
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(confirm).toHaveCount(0)
    await expect
      .poll(
        async () => (await ipc<{ content: string }>(page, 'get_block', { blockId: block })).content,
      )
      .toBe('Agent final')

    await revert.click()
    await confirm.getByRole('button', { name: 'Revert session', exact: true }).click()
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: 'Session reverted (2 actions)' }),
    ).toBeVisible()
    await expect(page.locator('[data-testid="mcp-activity-session-header"]')).toHaveCount(0)

    await openPage(page, 'Getting Started')
    await expect(
      page.locator(`[data-block-id="${block}"] [data-testid="block-static"]`),
    ).toHaveText(original)
  })
})
