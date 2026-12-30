/** The picture is looked at this small, in px: enough to tell what most of it is. */
const SIDE = 48

/**
 * Whether a loaded picture is dark ink on a clear ground, as a line drawing or a scanned formula
 * is: on a dark page there is nothing to see. `false` for a picture whose pixels another site
 * keeps to itself.
 */
export function isDarkInkOnClear(picture: HTMLImageElement): boolean {
  const canvas = Object.assign(document.createElement('canvas'), { width: SIDE, height: SIDE })
  const pen = canvas.getContext('2d', { willReadFrequently: true })
  if (pen === null) return false
  pen.drawImage(picture, 0, 0, SIDE, SIDE)
  let pixels: Uint8ClampedArray
  try {
    pixels = pen.getImageData(0, 0, SIDE, SIDE).data
  } catch {
    return false
  }
  return isMostlyClearAndDark(pixels)
}

/** Whether RGBA `pixels` are clear for a quarter or more, and what is on them is dark. */
export function isMostlyClearAndDark(pixels: ArrayLike<number>): boolean {
  let ink = 0
  let light = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const [r = 0, g = 0, b = 0, alpha = 0] = [
      pixels[i],
      pixels[i + 1],
      pixels[i + 2],
      pixels[i + 3],
    ]
    ink += alpha
    light += (alpha * (0.2126 * r + 0.7152 * g + 0.0722 * b)) / 255
  }
  const most = (pixels.length / 4) * 255
  return ink > 0 && ink <= 0.75 * most && light / ink < 0.35
}
