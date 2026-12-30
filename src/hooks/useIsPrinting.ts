import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'

import { isPrintFilling, PRINT_FILL } from '@/lib/print-fill'

/**
 * Whether the page is being printed: from `PRINT_FILL` or `beforeprint` to `afterprint`.
 * Paper is taken as `beforeprint` returns, hence `flushSync`.
 */
export function useIsPrinting(): boolean {
  const [printing, setPrinting] = useState(isPrintFilling)
  useEffect(() => {
    const start = () => flushSync(() => setPrinting(true))
    const end = () => flushSync(() => setPrinting(false))
    window.addEventListener(PRINT_FILL, start)
    window.addEventListener('beforeprint', start)
    window.addEventListener('afterprint', end)
    return () => {
      window.removeEventListener(PRINT_FILL, start)
      window.removeEventListener('beforeprint', start)
      window.removeEventListener('afterprint', end)
    }
  }, [])
  return printing
}
