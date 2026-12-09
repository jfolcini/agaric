import { expect, test } from './helpers'

/**
 * The boot gate's failure screen: boot cannot load the spaces, so the app
 * shows why and offers a retry instead of an empty shell (#2921). The fault is
 * a `list_spaces` that rejects until the spec clears `__failListSpaces`; the
 * wrapper has to be in place before the mock installs `invoke`, so it wraps the
 * assignment as `boot-ipc-counts.spec.ts` does.
 */

const FAULT = 'database is locked'

declare global {
  interface Window {
    __failListSpaces?: boolean
  }
}

function failListSpacesUntilCleared(message: string): void {
  window.__failListSpaces = true
  type Invoke = (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
  let internals: Record<string, unknown> | undefined
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    set(value: Record<string, unknown>) {
      internals = value
      let wrapped: Invoke | undefined
      Object.defineProperty(value, 'invoke', {
        configurable: true,
        get: () => wrapped,
        set: (fn: Invoke) => {
          wrapped = (cmd, args, opts) =>
            cmd === 'list_spaces' && window.__failListSpaces
              ? Promise.reject({ kind: 'database', message })
              : fn(cmd, args, opts)
        },
      })
    },
  })
}

test('a failed boot shows its diagnostics, copies them, and Retry starts the app once the fault clears @boot', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(failListSpacesUntilCleared, FAULT)
  await page.goto('/')

  const gate = page.getByRole('alert').filter({ hasText: 'Failed to start' })
  await expect(gate).toContainText(FAULT)

  const diagnostics = page.getByTestId('boot-diagnostics')
  await expect(diagnostics).toHaveCount(0)
  await gate.getByRole('button', { name: 'Show details', exact: true }).click()
  await expect(diagnostics).toContainText(`Error: ${FAULT}`)

  await diagnostics.getByRole('button', { name: 'Copy diagnostics', exact: true }).click()
  await expect(diagnostics.getByRole('button', { name: 'Copied!', exact: true })).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain(`Error: ${FAULT}`)
  expect(copied).toContain('User-Agent: ')

  await gate.getByRole('button', { name: 'Hide details', exact: true }).click()
  await expect(diagnostics).toHaveCount(0)

  await page.evaluate(() => {
    window.__failListSpaces = false
  })
  await gate.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(gate).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
})
