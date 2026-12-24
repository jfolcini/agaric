import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The title's and the block text's sizes (`src/index.css`) are font sizes; unknown, a `text-*`
// class reads as a colour and drops, or is dropped by, a real one.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['title', 'block-sm', 'block-chip'] }] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
