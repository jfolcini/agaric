/**
 * Runtime mock-drift detection for what `tsc` cannot see.
 *
 * `satisfies TypedHandlers` in `../handlers.ts` ties every typed handler to a
 * command in `src/lib/bindings.ts`, both ways. The raw-response handlers sit
 * outside it, and an unknown command reaches `dispatch` only at runtime.
 */

import { describe, expect, it, vi } from 'vitest'

import { logger } from '@/lib/logger'
import { dispatch, HANDLERS } from '@/lib/tauri-mock/handlers'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

/**
 * Commands handled by the mock with NO entry in `bindings.ts`, by design. A
 * raw-byte command returns a `tauri::ipc::Response` (an ArrayBuffer on the
 * wire, #2654), which cannot carry a `specta::Type`, so tauri-specta emits no
 * binding for it; the frontend calls it through the hand-written
 * `readAttachment` wrapper's raw `invoke`. Browser preview and e2e need the
 * bytes, so each must stay handled.
 */
const RAW_RESPONSE_COMMANDS: readonly string[] = ['read_attachment']

describe('tauri-mock HANDLERS drift detection', () => {
  it.each(RAW_RESPONSE_COMMANDS)('raw-response command %s keeps its handler', (cmd) => {
    expect(Object.keys(HANDLERS)).toContain(cmd)
  })

  it('unhandled command logs via logger.warn (not console.warn)', () => {
    const warnedLogger = vi.mocked(logger.warn)
    warnedLogger.mockClear()
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const bogus = 'definitely_not_a_real_command_FE_H_13'
    const result = dispatch(bogus, {})

    expect(result).toBeNull()
    expect(warnedLogger).toHaveBeenCalledWith('TauriMock', 'unhandled command', { command: bogus })
    expect(consoleWarnSpy).not.toHaveBeenCalled()

    consoleWarnSpy.mockRestore()
  })
})
