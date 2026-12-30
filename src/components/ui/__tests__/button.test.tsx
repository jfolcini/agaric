/**
 * Tests for the Button component.
 *
 * Validates:
 *  - Each size variant renders correctly
 *  - On a coarse pointer every text size paints one height with a 44 px hit
 *    area, and every icon size a 44 px box
 *  - a11y compliance via axe audit
 */

import { render, screen } from '@testing-library/react'
import { Plus, Star } from 'lucide-react'
import type * as React from 'react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { paletteIconsOf } from '@/__tests__/helpers/palette-icons'
import { Button } from '@/components/ui/button'

/** Helper: render a Button with a given size and return the DOM element. */
function renderButton(
  size: 'default' | 'xs' | 'sm' | 'icon' | 'icon-xs' | 'icon-sm',
  label = 'Click',
) {
  render(<Button size={size}>{label}</Button>)
  return screen.getByRole('button', { name: label })
}

describe('Button', () => {
  // -- Size variant rendering -------------------------------------------------

  it('renders default size variant', () => {
    const btn = renderButton('default')
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('h-9')
  })

  it('renders xs size variant', () => {
    const btn = renderButton('xs')
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('h-7')
  })

  it('renders sm size variant', () => {
    const btn = renderButton('sm')
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('h-8')
  })

  it('renders icon size variant', () => {
    const btn = renderButton('icon')
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('size-9')
  })

  it('renders icon-xs size variant', () => {
    const btn = renderButton('icon-xs')
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('size-6')
  })

  it('renders icon-sm size variant', () => {
    const btn = renderButton('icon-sm')
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('size-8')
  })

  // -- Coarse pointer media query overrides -----------------------------------

  // Below lg, a coarse pointer grows the label one step and the 44 px target
  // is an invisible hit area, so a row of buttons does not paint 44 px tall.
  // One height on a coarse pointer, the default's 36 px; the 44 px target is
  // an invisible hit area, so a row of buttons does not paint 44 px tall.
  it.each(['xs', 'sm'] as const)(
    '%s size paints 36 px on a coarse pointer, with a hit area',
    (size) => {
      const btn = renderButton(size)
      expect(btn.className).toContain('coarse:h-9')
      expect(btn.className).toContain('coarse:text-sm')
      expect(btn.className).toContain('touch-hit-area')
    },
  )

  it('default size is 36 px everywhere, with a hit area on a coarse pointer', () => {
    const btn = renderButton('default')
    expect(btn.className).toContain('h-9')
    expect(btn.className).not.toMatch(/coarse:h-/)
    expect(btn.className).toContain('touch-hit-area')
  })

  // A framed icon button is 36 px on a coarse pointer like the text buttons,
  // its 44 px target invisible; a frameless one keeps a 44 px box.
  it.each(['icon', 'icon-xs', 'icon-sm'] as const)(
    'a framed %s button is 36 px on a coarse pointer with a hit area',
    (size) => {
      const btn = renderButton(size)
      expect(btn.className).toContain('touch-hit-area')
      expect(btn.className).not.toContain('coarse:size-(--touch-target)')
      if (size !== 'icon') expect(btn.className).toContain('coarse:size-9')
    },
  )

  it.each(
    (['ghost', 'link'] as const).flatMap((variant) =>
      (['icon', 'icon-xs', 'icon-sm'] as const).map((size) => [variant, size] as const),
    ),
  )('a %s %s button keeps a 44 px box on a coarse pointer', (variant, size) => {
    render(
      <Button variant={variant} size={size}>
        Frameless
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Frameless' })
    expect(btn.className).toContain('coarse:size-(--touch-target)')
    expect(btn.className).not.toContain('coarse:size-9')
  })

  // -- active-press scale ---------------------------------------------

  // The press-compress scale lives once in the cva base; icon
  // variants no longer re-declare it.
  it('applies active:scale-[0.97] from the base on every size', () => {
    for (const size of ['default', 'sm', 'icon', 'icon-sm'] as const) {
      render(<Button size={size}>{`press-${size}`}</Button>)
      const btn = screen.getByRole('button', { name: `press-${size}` })
      expect(btn.className).toContain('active:scale-[0.97]')
      expect(btn.className).not.toContain('active:scale-95')
    }
  })

  // -- transition + icon sizing ----------------------------------------------

  // Tailwind v4 emits `active:scale-*` as the standalone `scale` property, which
  // `transform` does not transition, so the narrowed list must name it.
  it('transitions only paint properties plus the press scale, not `all`', () => {
    const btn = renderButton('default')
    expect(btn.className).not.toContain('transition-all')
    expect(btn.className).toContain(
      'transition-[color,background-color,border-color,box-shadow,opacity,transform,scale]',
    )
  })

  // The `xs` size keeps its own `size-3`; tailwind-merge must drop the base
  // `size-4` for them.
  it('sizes icons at size-4, and size-3 on the xs text button on a fine pointer', () => {
    const iconRule = '[:where(&)_svg]:size-'
    for (const size of ['default', 'icon-xs'] as const) {
      const btn = renderButton(size, `icons-${size}`)
      expect(btn.className).toContain(`${iconRule}4`)
      expect(btn.className).not.toContain(`${iconRule}3`)
    }
    const xs = renderButton('xs', 'icons-xs')
    expect(xs.className).toContain(`${iconRule}3`)
    // On a coarse pointer the xs button is the others' height, so its icon is too.
    expect(xs.className).toContain(`coarse:${iconRule}4`)
  })

  // -- palette icons ---------------------------------------------------

  it('paints ghost and outline icons with text-icon', () => {
    for (const variant of ['ghost', 'outline'] as const) {
      render(
        <Button variant={variant}>
          <Plus data-testid={`${variant}-icon`} />
          {variant}
        </Button>,
      )
      const btn = screen.getByRole('button', { name: variant })
      expect(paletteIconsOf(btn)).toEqual([screen.getByTestId(`${variant}-icon`)])
    }
  })

  it('leaves filled and link variants on their own text color', () => {
    for (const variant of ['default', 'destructive', 'secondary', 'link'] as const) {
      render(
        <Button variant={variant}>
          <Plus />
          {variant}
        </Button>,
      )
      expect(paletteIconsOf(screen.getByRole('button', { name: variant }))).toEqual([])
    }
  })

  it.each(['default', 'destructive', 'secondary'] as const)(
    'gives the filled %s variant a border in the system’s own colours, which paint no fill',
    (variant) => {
      render(<Button variant={variant}>Go</Button>)
      expect(screen.getByRole('button')).toHaveClass('forced-colors:border')
    },
  )

  it('lets a text-* class on the icon win over text-icon', () => {
    render(
      <Button variant="ghost">
        <Plus data-testid="plain" />
        <Star className="text-star" />
        Both
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Both' })
    expect(paletteIconsOf(btn)).toEqual([screen.getByTestId('plain')])
  })

  it('lets a text-* class on the button reach its icons', () => {
    render(
      <Button variant="ghost" className="text-muted-foreground hover:text-destructive">
        <Plus />
        Delete
      </Button>,
    )
    expect(paletteIconsOf(screen.getByRole('button', { name: 'Delete' }))).toEqual([])
  })

  it('keeps the tint when the button sets only a text size or alignment', () => {
    render(
      <Button variant="outline" className="text-xs text-left">
        <Plus data-testid="sized-icon" />
        Add filter
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Add filter' })
    expect(paletteIconsOf(btn)).toEqual([screen.getByTestId('sized-icon')])
  })

  it('has no a11y violations with a palette icon', async () => {
    const { container } = render(
      <Button variant="ghost">
        <Plus />
        Add
      </Button>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  // -- children -------------------------------------------------------

  it('renders text children', () => {
    render(<Button>Save</Button>)
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })

  it('renders element/fragment children', () => {
    render(
      <Button>
        <span aria-hidden="true">+</span>
        <span>Add item</span>
      </Button>,
    )
    // The aria-hidden icon span is excluded from the accessible name.
    expect(screen.getByRole('button', { name: 'Add item' })).toBeInTheDocument()
  })

  it('accepts children typed as React.ReactNode (type-level)', () => {
    // `children` is explicit in the prop type, so any ReactNode is accepted.
    const node: React.ReactNode = <span>typed</span>
    render(<Button>{node}</Button>)
    expect(screen.getByRole('button', { name: 'typed' })).toBeInTheDocument()
  })

  // -- loading ----------------------------------------------------------------

  it('while loading is disabled and busy, and keeps its name', () => {
    render(<Button loading>Save</Button>)
    const btn = screen.getByRole('button', { name: 'Save' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('aria-busy', 'true')
  })

  it('stays disabled by `disabled` once the loading is over', () => {
    render(
      <Button loading={false} disabled>
        Save
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Save' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('aria-busy', 'false')
    expect(btn.querySelector('[data-slot="spinner"]')).toBeNull()
  })

  it('takes the focus back that it lost by going off, unless something else has it', () => {
    const { rerender } = render(<Button>Export</Button>)
    const btn = screen.getByRole('button', { name: 'Export' })
    const other = document.createElement('input')
    document.body.append(other)
    // The browser does this to a button that goes off; here a field takes the focus and lets it go.
    const loseFocus = () => {
      other.focus()
      other.blur()
    }
    btn.focus()
    rerender(<Button disabled>Export</Button>)
    loseFocus()
    rerender(<Button>Export</Button>)
    expect(btn).toHaveFocus()

    rerender(<Button loading>Export</Button>)
    other.focus()
    rerender(<Button>Export</Button>)
    expect(other).toHaveFocus()

    // Off without the focus, it does not ask for it.
    other.blur()
    rerender(<Button disabled>Export</Button>)
    rerender(<Button>Export</Button>)
    expect(document.body).toHaveFocus()
    other.remove()
  })

  // The spinner has no size of its own, so it takes the icon's from the button
  // and the button keeps its width at every size.
  it.each([
    ['a leading icon', undefined, 'New page'],
    ['the icon of an icon button', 'icon', null],
  ] as const)('while loading shows the spinner in place of %s', (_, size, text) => {
    render(
      <Button loading size={size} aria-label="New page">
        <Plus data-testid="icon" />
        {text}
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'New page' })
    expect(screen.queryByTestId('icon')).toBeNull()
    const spinner = btn.firstElementChild
    expect(spinner).toHaveAttribute('data-slot', 'spinner')
    expect(spinner?.getAttribute('class')).not.toMatch(/absolute|\b(size|h|w)-/)
    expect(btn.childNodes).toHaveLength(text ? 2 : 1)
  })

  // The label still takes its room, so the button keeps its width.
  it('while loading without an icon lays the spinner over the hidden label', () => {
    render(<Button loading>Save</Button>)
    const btn = screen.getByRole('button', { name: 'Save' })
    expect(btn).toHaveClass('relative')
    expect(btn.querySelector('[data-slot="spinner"]')).toHaveClass('absolute')
    expect(screen.getByText('Save')).toHaveClass('opacity-0')
  })

  // One look for a button that is on, whatever its variant, and the pointer does not hide it.
  it.each(['outline', 'ghost', 'secondary'] as const)(
    'a pressed %s button is outlined',
    (variant) => {
      render(
        <Button variant={variant} aria-pressed>
          Regex
        </Button>,
      )
      const button = screen.getByRole('button', { name: 'Regex', pressed: true })
      expect(button).toHaveClass(
        'aria-pressed:bg-secondary',
        'dark:aria-pressed:bg-secondary',
        variant === 'outline'
          ? 'dark:aria-pressed:border-foreground'
          : 'aria-pressed:inset-ring-foreground',
      )
    },
  )

  it('takes no `loading` with `asChild` (type guard)', () => {
    const bad = (
      // @ts-expect-error — the spinner would take the child's place as the button.
      <Button asChild loading>
        <a href="/x">Nope</a>
      </Button>
    )
    expect(bad).toBeTruthy()
  })

  it('has no a11y violations while loading', async () => {
    const { container } = render(
      <>
        <Button loading>Save</Button>
        <Button loading>
          <Plus />
          New page
        </Button>
      </>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  // -- a11y -------------------------------------------------------------------

  it('has no a11y violations with default variant', async () => {
    const { container } = render(<Button>Accessible Button</Button>)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with icon size variant', async () => {
    const { container } = render(
      <Button size="icon" aria-label="Icon action">
        <span aria-hidden="true">X</span>
      </Button>,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // Destructive surface uses the semantic --destructive-foreground
  // token (per-theme) rather than a hardcoded text-white literal.
  it('destructive variant uses the destructive-foreground token, not text-white', () => {
    render(<Button variant="destructive">Delete</Button>)
    const btn = screen.getByRole('button', { name: 'Delete' })
    expect(btn.className).toContain('text-destructive-foreground')
    expect(btn.className).not.toContain('text-white')
  })

  it('has no a11y violations with destructive variant', async () => {
    const { container } = render(<Button variant="destructive">Delete</Button>)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
