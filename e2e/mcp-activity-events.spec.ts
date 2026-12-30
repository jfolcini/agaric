import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { emitMockEvent, expect, pauseClock, test } from './helpers'

/**
 * E2E — live `mcp:activity` events into the Agent access settings tab
 * (unblocking #2686's documented gaps).
 *
 * `useMcpActivityFeed` (`src/hooks/useMcpActivityFeed.ts`) subscribes to the
 * `mcp:activity` Tauri event via `listen()` and appends each delivered
 * `ActivityEntry` to the feed shown by `ActivityFeed`
 * (`src/components/agent-access/ActivityFeed.tsx`). Before #2683 the
 * tauri-mock never delivered an event to a registered `listen()` callback,
 * so this whole surface — and everything gated on it — was structurally
 * untestable:
 *
 *   1. Live `mcp:activity` delivery into the feed — UNBLOCKED here (first
 *      test): `window.__emitMockEvent('mcp:activity', entry)` now reaches
 *      the hook's `listen()` callback exactly as a real backend event would.
 *   2. Non-empty feed content — UNBLOCKED as a side effect: the feed's
 *      `entries` state is populated ENTIRELY by live events (see
 *      `useMcpActivityFeed.ts`'s `setEntries` in the `listen()` handler) —
 *      `get_mcp_recent_activity` (the mock's stateless backfill handler,
 *      always `[]`) is irrelevant to this path.
 *   3. `SessionRevertControls` (renders only when a session accumulates
 *      ≥ 2 undoable ops) — UNBLOCKED here (second test): two `mcp:activity`
 *      events sharing a `sessionId`, both agent-authored RW successes with
 *      an `opRef`, are enough to cross the ≥ 2 threshold purely via events.
 *
 * The feed renders with both access toggles off, which is how every test
 * here reaches it.
 */

async function openAgentAccessTab(page: import('@playwright/test').Page) {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Agent access' }).click()
  await expect(page.locator('[data-testid="settings-panel-agent"]')).toBeVisible()
}

test.describe('mcp:activity live events (#2683 / #2686) @mcp', () => {
  test('a live mcp:activity event populates the previously-empty feed', async ({ page }) => {
    await openAgentAccessTab(page)

    // Empty state renders before any activity arrives — `get_mcp_recent_activity`
    // is a stateless mock handler that always answers `[]`.
    await expect(page.getByText('No agent activity yet.', { exact: false })).toBeVisible()

    await emitMockEvent(page, 'mcp:activity', {
      toolName: 'search_blocks',
      summary: 'Searched for "quarterly report"',
      timestamp: new Date().toISOString(),
      actorKind: 'agent',
      agentName: 'claude',
      result: { kind: 'ok' },
      sessionId: 'session-1',
      pageId: SEED_IDS.PAGE_QUICK_NOTES,
    })

    const row = page.locator('[data-testid="mcp-activity-row"]')
    await expect(row).toHaveCount(1)
    await expect(page.getByText('Searched for "quarterly report"')).toBeVisible()

    // The page the call was about, by name, one click away.
    await row.getByRole('button', { name: 'Quick Notes', exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
  })

  test('two agent-authored RW ops in one session render the bulk-revert session header', async ({
    page,
  }) => {
    await openAgentAccessTab(page)

    const now = Date.now()
    await emitMockEvent(page, 'mcp:activity', {
      toolName: 'append_block',
      summary: 'Appended a block to "Quick Notes"',
      timestamp: new Date(now).toISOString(),
      actorKind: 'agent',
      agentName: 'claude',
      result: { kind: 'ok' },
      sessionId: 'session-2',
      opRef: { device_id: 'device-a', seq: 1 },
    })
    await emitMockEvent(page, 'mcp:activity', {
      toolName: 'update_block_content',
      summary: 'Updated a block in "Quick Notes"',
      timestamp: new Date(now + 1000).toISOString(),
      actorKind: 'agent',
      agentName: 'claude',
      result: { kind: 'ok' },
      sessionId: 'session-2',
      opRef: { device_id: 'device-a', seq: 2 },
    })

    await expect(page.locator('[data-testid="mcp-activity-row"]')).toHaveCount(2)

    const sessionHeader = page.locator('[data-testid="mcp-activity-session-header"]')
    await expect(sessionHeader).toBeVisible()
    await expect(sessionHeader).toHaveAttribute('data-session-id', 'session-2')
    await expect(page.locator('[data-testid="mcp-activity-revert-session"]')).toBeVisible()
  })

  // The compiled settings tab caches the feed on its entries, so only the
  // built bundle can show a row's time standing still.
  test("a row's time ages as time passes", async ({ page }) => {
    await page.clock.install()
    await openAgentAccessTab(page)
    await pauseClock(page)

    await emitMockEvent(page, 'mcp:activity', {
      toolName: 'search_blocks',
      summary: 'Searched for "quarterly report"',
      timestamp: await page.evaluate(() => new Date().toISOString()),
      actorKind: 'agent',
      agentName: 'claude',
      result: { kind: 'ok' },
      sessionId: 'session-3',
    })
    const time = page.locator('[data-testid="mcp-activity-row"] time')
    await expect(time).toHaveText('just now')

    await page.clock.fastForward('05:00')
    await expect(time).toHaveText('5m ago')
  })
})
