import { describe, expect, it, vi } from 'vitest'

import { isDarkInkOnClear, isMostlyClearAndDark } from '@/lib/dark-ink'

const CLEAR = [0, 0, 0, 0]
const BLACK = [0, 0, 0, 255]
const WHITE = [255, 255, 255, 255]
const NAVY = [20, 30, 90, 255]

const picture = (...pixels: number[][]) => pixels.flat()

describe('isMostlyClearAndDark', () => {
  it.each([
    ['black lines on nothing', picture(CLEAR, CLEAR, CLEAR, BLACK), true],
    ['navy lines, half clear', picture(CLEAR, CLEAR, NAVY, NAVY), true],
    ['white lines on nothing', picture(CLEAR, CLEAR, CLEAR, WHITE), false],
    ['a dark photo, which fills its frame', picture(BLACK, BLACK, BLACK, NAVY), false],
    ['black on white paper', picture(WHITE, WHITE, WHITE, BLACK), false],
    ['a light drawing with dark lines on nothing', picture(CLEAR, CLEAR, WHITE, BLACK), false],
    ['nothing at all', picture(CLEAR, CLEAR, CLEAR, CLEAR), false],
  ])('%s: %s', (_what, pixels, dark) => {
    expect(isMostlyClearAndDark(pixels)).toBe(dark)
  })
})

describe('isDarkInkOnClear', () => {
  it('leaves a picture it may not read as it is', () => {
    const pen = {
      drawImage: () => {},
      getImageData: () => {
        throw new DOMException('tainted', 'SecurityError')
      },
    }
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    canvas.mockReturnValue(pen as unknown as ReturnType<HTMLCanvasElement['getContext']>)
    expect(isDarkInkOnClear(new Image())).toBe(false)
    expect(canvas).toHaveBeenCalledTimes(1)
    canvas.mockRestore()
  })
})
