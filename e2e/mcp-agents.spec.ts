// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  activeDialog,
  axeViolations,
  emitMockEvent,
  expect,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  readClipboard,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E — Settings → Agent access → Agents: add an agent, copy its
 * config, revoke it, with axe on the empty state, the list and the dialog.
 * Focus returns to "Add agent" after each, which the vitest DOM cannot show
 * (Radix's close-time focus).
 */

/** The axe violations inside `selector`, by rule id. */
function structuralViolations(page: Page, selector: string): Promise<string[]> {
  // Colour contrast follows the design tokens, not this card's structure.
  return axeViolations(page, selector, { rules: { 'color-contrast': { enabled: false } } })
}

test.describe('Agents card @mcp', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'Agent access' }).click()
    await expect(page.locator('[data-testid="settings-panel-agent"]')).toBeVisible()
  })

  test('adds an agent, lists it, and revokes it', async ({ page }) => {
    const rows = page.getByTestId('mcp-agent-row')
    await expect(page.getByText('No agents yet')).toBeVisible()
    await expect(rows).toHaveCount(0)
    expect(await structuralViolations(page, '[data-testid="settings-panel-agent"]')).toEqual([])

    await page.getByRole('button', { name: 'Add agent' }).click()
    const dialog = activeDialog(page)
    await dialog.getByLabel('Name').fill('Planner')
    await dialog.getByRole('radio', { name: 'Read and write' }).click()
    expect(await structuralViolations(page, '[data-slot="dialog-content"]')).toEqual([])
    await dialog.getByLabel('Name').press('Enter')

    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Planner')
    await expect(rows).toContainText('Read and write')
    await expect(rows).toContainText('All spaces · Never used')
    await expect(page.getByRole('button', { name: 'Add agent' })).toBeFocused()
    expect(await structuralViolations(page, '[data-testid="settings-panel-agent"]')).toEqual([])

    await page.getByRole('button', { name: 'Revoke Planner' }).click()
    await activeAlertDialog(page).getByRole('button', { name: 'Revoke' }).click()

    await expect(rows).toHaveCount(0)
    await expect(page.getByText('No agents yet')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add agent' })).toBeFocused()
  })

  test('adds an agent that writes in one space and only reads another', async ({ page }) => {
    await page.getByRole('button', { name: 'Add agent' }).click()
    const dialog = activeDialog(page)
    await dialog.getByLabel('Name').fill('Drafter')
    await dialog.getByRole('radio', { name: 'Read and write' }).click()
    await dialog.getByRole('checkbox', { name: 'All spaces, including new ones' }).click()
    await dialog.getByRole('checkbox', { name: 'Personal' }).click()
    await dialog.getByRole('checkbox', { name: 'Work' }).click()
    await dialog
      .getByRole('radiogroup', { name: 'Access Personal' })
      .getByRole('radio', { name: 'Read only' })
      .click()
    expect(await structuralViolations(page, '[data-slot="dialog-content"]')).toEqual([])
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()

    await page.getByRole('tab', { name: 'General' }).click()
    await page.getByRole('tab', { name: 'Agent access' }).click()
    const row = page.getByTestId('mcp-agent-row')
    await expect(row).toContainText('Read and write')
    await expect(row).toContainText('Personal (Read only), Work · Never used')
    const { SPACE_PERSONAL, SPACE_WORK } = SEED_IDS
    expect(await ipc(page, 'list_mcp_agents', {})).toMatchObject([
      {
        mode: 'read_write',
        space_ids: [SPACE_PERSONAL, SPACE_WORK],
        read_only_space_ids: [SPACE_PERSONAL],
      },
    ])
  })

  test("copies the agent's config with its token and the socket", async ({ page }) => {
    await page.getByRole('button', { name: 'Add agent' }).click()
    const dialog = activeDialog(page)
    await dialog.getByLabel('Name').fill('Planner')
    await dialog.getByLabel('Name').press('Enter')
    await expect(page.getByTestId('mcp-agent-row')).toContainText('Planner')
    const [agent] = await ipc<Array<{ id: string; token: string }>>(page, 'list_mcp_agents', {})
    const token = agent?.token ?? ''
    // The tail of the id the config's server name ends with, lowercased.
    const tail = (agent?.id ?? '').slice(-6).toLowerCase()
    // Where the bridge binary and the socket are: the mock's fixed paths, or the bridge vault's.
    const status = await ipc<{
      bridge_command: string
      bridge_args: string[]
      socket_path: string
    }>(page, 'get_mcp_status', {})
    expect(status.bridge_args).toEqual([])
    expect(token).toMatch(/^agt_[0-9a-f]{32}$/)

    await page.getByRole('button', { name: 'Copy Claude Code command for Planner' }).click()
    await expect(page.getByText('Claude Code command copied')).toBeVisible()
    expect(await readClipboard(page)).toBe(
      `claude mcp add -s user agaric-planner-${tail} -- "${status.bridge_command}" --socket "${status.socket_path}" --token ${token}`,
    )

    await page.getByRole('button', { name: 'Copy Claude Desktop config for Planner' }).click()
    await expect(page.getByText('Claude Desktop config copied')).toBeVisible()
    const config = JSON.parse(await readClipboard(page)) as {
      mcpServers: Record<string, { command: string; args: string[] }>
    }
    expect(Object.values(config.mcpServers)).toEqual([
      {
        command: status.bridge_command,
        args: ['--socket', status.socket_path, '--token', token],
      },
    ])
  })
})

async function openAgentAccess(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Agent access')
  await expect(page.getByTestId('settings-panel-agent')).toBeVisible()
}

test.describe('Agent grants and agent undo @mcp @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Cancel adds nothing; an agent granted one space read-only keeps that grant', async ({
    page,
  }) => {
    await openAgentAccess(page)
    const rows = page.getByTestId('mcp-agent-row')
    const add = page.getByRole('button', { name: 'Add agent', exact: true })

    await add.click()
    let dialog = activeDialog(page)
    await dialog.getByLabel('Name').fill('Scoped')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByTestId('create-agent-dialog')).toHaveCount(0)
    await expect(rows).toHaveCount(0)

    await add.click()
    dialog = activeDialog(page)
    await dialog.getByLabel('Name').fill('Scoped')
    await dialog.getByRole('radio', { name: 'Read and write', exact: true }).click()
    await dialog.getByRole('radio', { name: 'Read only', exact: true }).click()
    await dialog.getByRole('checkbox', { name: 'All spaces, including new ones' }).click()
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled()
    await dialog.getByRole('checkbox', { name: 'Work', exact: true }).click()
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(rows).toHaveCount(1)

    await navigateToView(page, 'Journal')
    await openAgentAccess(page)
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Scoped')
    await expect(rows).toContainText('Read only')
    await expect(rows).toContainText('Work · Never used')
    expect(
      await ipc<Array<{ name: string; mode: string; space_ids: string[] | null }>>(
        page,
        'list_mcp_agents',
        {},
      ),
    ).toEqual([
      expect.objectContaining({
        name: 'Scoped',
        mode: 'read_only',
        space_ids: [SEED_IDS.SPACE_WORK],
      }),
    ])
  })

  test("Undo on an agent's activity row reverts the edit it made", async ({ page }) => {
    const pageId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Agent Undo',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const block = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'Written by me',
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    const edit = await ipc<{ op_refs: Array<{ device_id: string; seq: number }> }>(
      page,
      'edit_block',
      { blockId: block.id, toText: 'Rewritten by an agent', baseText: null },
    )
    await settleBackend(page)

    await openAgentAccess(page)
    await emitMockEvent(page, 'mcp:activity', {
      toolName: 'update_block_content',
      summary: 'Updated a block in "Agent Undo"',
      timestamp: new Date().toISOString(),
      actorKind: 'agent',
      agentName: 'claude',
      result: { kind: 'ok' },
      sessionId: 'session-undo',
      opRef: edit.op_refs[0],
    })
    const undo = page.getByRole('button', { name: 'Undo this agent action', exact: true })
    await undo.click()
    await expect(page.getByText('Agent action undone', { exact: true })).toBeVisible()
    await expect(undo).toHaveCount(0)

    await openPage(page, 'Agent Undo')
    await expect(page.locator('[data-testid="block-static"]')).toHaveText(['Written by me'])
  })

  test('Copy socket path copies the path the switch reveals', async ({ page }) => {
    await openAgentAccess(page)
    await page.getByRole('switch', { name: 'Let agents connect' }).click()
    const socket = page.getByTestId('mcp-socket-path')
    await expect(socket).toHaveText(/[/\\]mcp\.sock$/)

    await page.getByRole('button', { name: 'Copy socket path', exact: true }).click()
    await expect(page.getByText('Socket path copied', { exact: true })).toBeVisible()
    expect(await readClipboard(page)).toBe(await socket.textContent())
  })
})
