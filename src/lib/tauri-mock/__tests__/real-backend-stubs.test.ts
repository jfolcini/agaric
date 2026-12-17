/**
 * #6529 — the commands the mock leaves to the real backend refuse with a
 * validation error naming themselves, so `npm run dev` says why the action did
 * nothing. Every command whose conformance ops are waived on the mock is one of
 * them, so a waiver cannot outlive its stub.
 */

import { describe, expect, it } from 'vitest'

import { COMMANDS_BACKEND_ONLY } from '@/lib/tauri-mock/__tests__/conformance-command'
import { dispatch } from '@/lib/tauri-mock/handlers'

const STUBBED = [
  ...Object.keys(COMMANDS_BACKEND_ONLY),
  'compute_edit_diff',
  'compute_block_vs_current_diff',
  'list_adoption_folder',
  'read_adoption_file',
  'preview_mirror_adoption',
  'adopt_mirror_folder',
]

describe('commands the mock leaves to the real backend (#6529)', () => {
  it.each(STUBBED)('%s refuses, naming itself and the real backend', (command) => {
    let thrown: unknown = null
    try {
      dispatch(command, {})
    } catch (err) {
      thrown = err
    }

    expect(thrown).toMatchObject({
      kind: 'validation',
      message: expect.stringContaining(`${command} needs the real backend`),
    })
  })
})
