/**
 * Lets the mouse wheel scroll `strip` sideways; returns what stops it. A listener of its own, since
 * React adds `onWheel` as a passive one, which cannot keep the wheel from what is behind.
 */
export function wheelScrollsSideways(strip: HTMLElement): () => void {
  const onWheel = (e: WheelEvent) => {
    const sideways = Math.abs(e.deltaX) >= Math.abs(e.deltaY)
    if (e.ctrlKey || sideways || strip.scrollWidth <= strip.clientWidth) return
    e.preventDefault()
    strip.scrollLeft += e.deltaY
  }
  strip.addEventListener('wheel', onWheel, { passive: false })
  return () => strip.removeEventListener('wheel', onWheel)
}
