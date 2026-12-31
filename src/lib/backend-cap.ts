/**
 * `cap`, or the lower one an e2e build is given, so a spec goes past it on a short page
 * (`e2e/batch-toolbar-actions.spec.ts`).
 */
export function orLowered(cap: number): number {
  if (import.meta.env.VITE_E2E) {
    const lowered = (window as { __backendListCap?: unknown }).__backendListCap
    if (typeof lowered === 'number') return lowered
  }
  return cap
}
