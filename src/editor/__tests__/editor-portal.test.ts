import { afterEach, expect, it } from 'vitest'

import { focusStaysInEditor } from '@/editor/editor-portal'

afterEach(() => document.body.replaceChildren())

/** A menu of the editor on screen, which an animation out keeps visible while it plays. */
function menu(state: string): HTMLElement {
  const el = document.createElement('div')
  el.dataset['editorPortal'] = ''
  el.dataset['state'] = state
  el.checkVisibility = () => true
  document.body.append(el)
  return el
}

it.each([
  ['an open menu keeps the block edited', 'open', true],
  ['one on its way out does not', 'closed', false],
])('focus gone nowhere: %s', (_name, state, stays) => {
  const wrapper = document.createElement('div')
  document.body.append(wrapper)
  menu(state)
  expect(focusStaysInEditor(wrapper, null)).toBe(stays)
})
