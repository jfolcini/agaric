import { afterEach, expect, it, vi } from 'vitest'

import { orLowered } from '@/lib/backend-cap'

const page = window as { __backendListCap?: unknown }

afterEach(() => {
  vi.unstubAllEnvs()
  delete page.__backendListCap
})

it('lowers a cap in the e2e build only, and only by a number', () => {
  page.__backendListCap = 250
  expect(orLowered(5000)).toBe(5000)
  vi.stubEnv('VITE_E2E', 'true')
  expect(orLowered(5000)).toBe(250)
  page.__backendListCap = '250'
  expect(orLowered(5000)).toBe(5000)
  delete page.__backendListCap
  expect(orLowered(5000)).toBe(5000)
})
