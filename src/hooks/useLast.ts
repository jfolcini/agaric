import { useState } from 'react'

/** The last `value` there was: what an overlay shows while it leaves, its opener having let go of it. */
export function useLast<T extends object | string>(value: T | null | undefined): T | null {
  const [last, setLast] = useState<T | null>(null)
  if (value != null && value !== last) setLast(value)
  return value ?? last
}
