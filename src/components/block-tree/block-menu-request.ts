/** The block menu asked for by a key on a block's row, or by a click on its grip. */

/** A `contextmenu` that says whether the menu opens with *Turn into* open. */
export class BlockMenuRequest extends MouseEvent {
  readonly turnInto: boolean

  constructor(turnInto: boolean, init: MouseEventInit) {
    super('contextmenu', { ...init, bubbles: true, cancelable: true })
    this.turnInto = turnInto
  }
}

/** Open the menu of the block that `control`, its grip, is in, below that control. */
export function requestMenuBelow(control: Element): void {
  const { left, bottom } = control.getBoundingClientRect()
  control.dispatchEvent(new BlockMenuRequest(false, { clientX: left, clientY: bottom }))
}

/** Open the menu of the block `row` (`li[data-block-id]`) holds, below the start of its text. */
export function requestBlockMenu(row: Element, turnInto = false): void {
  const text = row.querySelector('[data-testid="block-content"]') ?? row
  const { left, top } = text.getBoundingClientRect()
  const line = Number.parseFloat(getComputedStyle(text).lineHeight) || 0
  row
    .querySelector('.sortable-block')
    ?.dispatchEvent(new BlockMenuRequest(turnInto, { clientX: left, clientY: top + line }))
}
