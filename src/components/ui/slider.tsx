/**
 * Slider — a single-thumb Radix slider (a media player's seek bar).
 *
 * The thumb is the `role="slider"` element, so the accessible name and the
 * spoken value (`aria-valuetext`, e.g. "0:33 of 1:15") go on it. On a coarse
 * pointer the whole 44 px tall root takes the press, as the track alone is a
 * few pixels high.
 */

import { Slider as SliderPrimitive } from 'radix-ui'
import type * as React from 'react'

import { cn } from '@/lib/utils'

type SliderProps = React.ComponentProps<typeof SliderPrimitive.Root> & {
  'aria-label': string
  'aria-valuetext'?: string | undefined
}

const Slider = ({
  ref,
  className,
  'aria-label': ariaLabel,
  'aria-valuetext': ariaValueText,
  ...props
}: SliderProps) => (
  <SliderPrimitive.Root
    ref={ref}
    data-slot="slider"
    className={cn(
      'relative flex h-5 w-full cursor-pointer touch-none items-center select-none coarse:h-(--touch-target)',
      'data-disabled:cursor-not-allowed data-disabled:opacity-50',
      className,
    )}
    {...props}
  >
    <SliderPrimitive.Track
      data-slot="slider-track"
      className="relative h-1 w-full grow overflow-hidden rounded-full bg-muted-foreground/20 contrast-more:bg-muted-foreground/50"
    >
      <SliderPrimitive.Range data-slot="slider-range" className="absolute h-full bg-primary" />
    </SliderPrimitive.Track>
    <SliderPrimitive.Thumb
      data-slot="slider-thumb"
      aria-label={ariaLabel}
      aria-valuetext={ariaValueText}
      className="block size-3.5 rounded-full border-2 border-primary bg-background shadow-(--shadow-resting) transition-[scale] hover:scale-110 focus-ring-visible coarse:size-5"
    />
  </SliderPrimitive.Root>
)
Slider.displayName = 'Slider'

export { Slider }
