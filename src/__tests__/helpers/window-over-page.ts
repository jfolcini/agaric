import { onTestFinished } from 'vitest'

/** Opens a dialog or a sheet over the page, in one element with its overlay, until the test ends; `close` closes it sooner. */
export function openWindowOverPage(slot = 'dialog-overlay'): { close: () => void } {
  const overlay = document.createElement('div')
  overlay.setAttribute('role', 'dialog')
  overlay.dataset['slot'] = slot
  overlay.dataset['state'] = 'open'
  document.body.append(overlay)
  onTestFinished(() => overlay.remove())
  return { close: () => overlay.remove() }
}
