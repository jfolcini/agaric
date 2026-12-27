/** What a paste makes of what other apps put on the clipboard: `clipboard-html/`. */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { pastedInput } from '@/editor/pasted-input'

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'clipboard-html', `${name}.html`), 'utf8')

const LINES = 'Bring the **big** map\nand [water](https://example.com/water)\n'
const LIST = '- Food\n  - Bread\n  - _Cheese_\n- Tent\n'
const TASKS = '- [ ] Book the train\n- [x] Ask Ana\n'
const STEPS = '1. Pack\n2. Leave\n'

describe('HTML another app copied', () => {
  it.each([
    [
      'notion',
      `## Trip\n\n${LINES}\n${LIST}${TASKS.replace('Ana', '`Ana`')}${STEPS}\n\`\`\`js\ngo()\n\`\`\`\n`,
    ],
    ['google-docs', `## Trip\n\n${LINES}\n${LIST.replace('Bread', '~~Bread~~')}${TASKS}${STEPS}`],
    ['word', `## Trip\n\n${LINES}\n${LIST}${STEPS}`],
    [
      'logseq',
      '- Trip\n  - Bring the **big** map\n  - Food\n    - Bread\n    - _Cheese_\n- Tent\n',
    ],
    ['obsidian', `## Trip\n\n${LINES}\n${LIST}${TASKS}`],
    [
      'web-page',
      `## Trip\n\n${LINES}\n> Said once.\n\n${LIST}\n| Day | Town |\n| --- | --- |\n| 1 | Vigo |\n`,
    ],
  ])('%s keeps its headings, marks, lists, tasks and lines', async (name, text) => {
    expect(await pastedInput(fixture(name), '')).toEqual({ kind: 'text', text })
  })
})
