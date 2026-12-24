/** Errors thrown out of an event handler, which React reports to the window and no assertion sees. */

import { onTestFinished } from 'vitest'

/** What is thrown so for the rest of the test, as it comes. */
export function uncaughtErrors(): unknown[] {
  const errors: unknown[] = []
  const onError = (e: ErrorEvent) => errors.push(e.error)
  window.addEventListener('error', onError)
  onTestFinished(() => window.removeEventListener('error', onError))
  return errors
}
