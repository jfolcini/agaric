// Shared Sonner mock used by the global vi.mock('sonner') in src/test-setup.ts
// and available for individual test files to import when they need to assert
// on specific toast calls.
//
// Usage (default via setupFiles): tests that just need sonner to not blow up
// require no further action — the global mock from test-setup.ts applies
// automatically.
//
// Usage (assertions): test files that want to assert on toast calls can import
// `toast` from `sonner` directly (the global mock returns the singleton below)
// and call `vi.mocked(toast.error).toHaveBeenCalledWith(...)`. Or import the
// `toast` singleton from this file for direct access.
//
// Usage (overrides): tests that need custom capture variables can still
// declare their own per-file `vi.mock('sonner', () => ({ ... }))`, which
// overrides this shared mock for that file. The shared mock is therefore
// opt-out, not opt-in.
import { createElement } from 'react'
import { vi } from 'vitest'

// A callable mock function with method properties attached — sonner's `toast`
// can be called directly (`toast('msg')`) and also exposes typed methods
// (`toast.error`, `toast.success`, etc.).
type ToastMock = ReturnType<typeof vi.fn> & {
  error: ReturnType<typeof vi.fn>
  success: ReturnType<typeof vi.fn>
  warning: ReturnType<typeof vi.fn>
  info: ReturnType<typeof vi.fn>
  message: ReturnType<typeof vi.fn>
  loading: ReturnType<typeof vi.fn>
  promise: ReturnType<typeof vi.fn>
  custom: ReturnType<typeof vi.fn>
  dismiss: ReturnType<typeof vi.fn>
}

export const toast: ToastMock = Object.assign(vi.fn(), {
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  message: vi.fn(),
  loading: vi.fn(),
  promise: vi.fn(),
  custom: vi.fn(),
  dismiss: vi.fn(),
})

// React-only props on the real sonner `<Toaster>` that are meaningless as DOM
// attributes. Spreading them onto a `<section>` triggers React "does not
// Recognize the <foo> prop on a DOM element" warnings. We filter
// them out before forwarding the rest (which intentionally includes
// `data-*` / `aria-*` / `className` / `style` etc. for test inspection).
const TOASTER_REACT_ONLY_PROPS = new Set([
  'richColors',
  'closeButton',
  'expand',
  'visibleToasts',
  'position',
  'theme',
  'offset',
  'hotkey',
  'duration',
  'gap',
  'loadingIcon',
  'icons',
  'toastOptions',
  'cn',
  'invert',
  'dir',
  'pauseWhenPageIsHidden',
  'swipeDirections',
])

export const useSonner = () => ({ toasts: [] })

// Stub component exports so `import { Toaster } from 'sonner'` in app code
// doesn't crash when resolved through the mock. Accepts ref as a prop so that
// the UI wrapper in `src/components/ui/sonner.tsx` (which forwards its ref to
// the inner `Toaster`) can still attach to a real DOM node in unit tests —
// see `src/components/ui/__tests__/sonner.test.tsx`.
export const Toaster = ({
  ref,
  ...props
}: { ref?: React.Ref<HTMLElement> } & Record<string, unknown>) => {
  const domProps: Record<string, unknown> = {}
  for (const key of Object.keys(props)) {
    if (!TOASTER_REACT_ONLY_PROPS.has(key)) {
      domProps[key] = props[key]
    }
  }
  // Surface `theme` the same way the real sonner does (sonner 2.x
  // stamps `data-sonner-theme` on its toaster element) so tests can assert
  // the app passes the active theme through.
  if (typeof props['theme'] === 'string') {
    domProps['data-sonner-theme'] = props['theme']
  }
  if (typeof props['position'] === 'string') {
    domProps['data-sonner-position'] = props['position']
  }
  return createElement('section', {
    ref,
    'data-testid': 'sonner-toaster-mock',
    ...domProps,
  })
}
;(Toaster as { displayName?: string }).displayName = 'Toaster'

/** Reset all toast mock state. Call from test `beforeEach` if needed. */
export function resetToastMocks() {
  toast.mockReset()
  toast.error.mockReset()
  toast.success.mockReset()
  toast.warning.mockReset()
  toast.info.mockReset()
  toast.message.mockReset()
  toast.loading.mockReset()
  toast.promise.mockReset()
  toast.custom.mockReset()
  toast.dismiss.mockReset()
}
