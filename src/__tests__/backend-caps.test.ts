/**
 * The frontend chunks its batch and undo calls by hand-kept copies of the
 * backend's ceilings. A copy larger than the backend's is a call it refuses.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { expect, it } from 'vitest'

import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { MAX_REVERT_OPS as MOCK_MAX_REVERT_OPS } from '@/lib/tauri-mock/space-move'
import { MAX_REVERT_OPS } from '@/stores/undo'

/** The Rust `usize` constant `name` that `file`, under `src-tauri/`, declares. */
function backendCap(file: string, name: string): number {
  const source = readFileSync(path.resolve(import.meta.dirname, '../../src-tauri', file), 'utf8')
  const declared = new RegExp(`^pub const ${name}: usize = (\\d+);$`, 'm').exec(source)
  if (!declared?.[1]) throw new Error(`Could not locate \`${name}\` in ${file}`)
  return Number(declared[1])
}

it('MAX_BATCH_BLOCK_IDS is the backend’s', () => {
  expect(MAX_BATCH_BLOCK_IDS).toBe(
    backendCap('agaric-store/src/pagination/mod.rs', 'MAX_BATCH_BLOCK_IDS'),
  )
})

it('MAX_REVERT_OPS is the backend’s, in the store and in the mock', () => {
  const backend = backendCap('src/commands/history.rs', 'MAX_REVERT_OPS')
  expect(MAX_REVERT_OPS).toBe(backend)
  expect(MOCK_MAX_REVERT_OPS).toBe(backend)
})
