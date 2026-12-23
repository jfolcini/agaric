import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// @ts-expect-error -- plain .mjs CI script, no type declarations
import StallReporter from '../../scripts/vitest-stall-reporter.mjs'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('names the files a run is still in after 10 minutes, and how far each got', () => {
  const printed: string[] = []
  vi.spyOn(console, 'error').mockImplementation((line: string) => void printed.push(line))
  const reporter = new StallReporter()
  reporter.onInit()
  for (const moduleId of ['done.ts', 'stuck.ts', 'loading.ts']) {
    reporter.onTestModuleQueued({ moduleId })
  }
  reporter.onTestModuleCollected({ moduleId: 'done.ts' })
  reporter.onTestModuleCollected({ moduleId: 'stuck.ts' })
  reporter.onTestModuleEnd({ moduleId: 'done.ts' })

  vi.advanceTimersByTime(10 * 60_000 - 1)
  expect(printed).toEqual([])

  vi.advanceTimersByTime(1)
  expect(printed.slice(1, -1)).toEqual(['  stuck.ts: running its tests', '  loading.ts: importing'])
  expect(printed.at(-1)).toMatch(/PID\s+PPID\s+STAT/)
})

it('still names the files where `ps` cannot run', () => {
  const printed: string[] = []
  vi.spyOn(console, 'error').mockImplementation((line: string) => void printed.push(line))
  vi.stubEnv('PATH', '')
  const reporter = new StallReporter()
  reporter.onInit()
  reporter.onTestModuleQueued({ moduleId: 'stuck.ts' })

  vi.advanceTimersByTime(10 * 60_000)

  expect(printed.slice(1)).toEqual([
    '  stuck.ts: importing',
    'No process list: Error: spawnSync ps ENOENT',
  ])
})
