import { onTestFinished } from 'vitest'

/** Opens what a dialog or a sheet puts over the page, until the test ends; `close` closes it sooner. */
export function openWindowOverPage(slot = 'dialog-overlay'): { close: () => void } {
  const overlay = document.createElement('div')
  overlay.dataset['slot'] = slot
  overlay.dataset['state'] = 'open'
  document.body.append(overlay)
  onTestFinished(() => overlay.remove())
  return { close: () => overlay.remove() }
}
