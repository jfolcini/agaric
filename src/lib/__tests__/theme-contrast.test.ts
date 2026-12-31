/**
 * WCAG AA contrast regression guard for theme OKLCH tokens.
 *
 * Several theme color tokens in `src/index.css` are used as body text on a
 * paired background (e.g. a Button label `--primary-foreground` on `--primary`,
 * or muted helper text `--muted-foreground` on `--background`). WCAG 2.x
 * requires a contrast ratio of at least 4.5:1 for normal-size text.
 *
 * This test recomputes contrast from scratch (OKLCH → linear sRGB →
 * relative luminance → WCAG ratio) from the declarations in `src/index.css`,
 * so a real regression, not a guessed number, fails the suite.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { readAppCss } from '@/__tests__/helpers/app-css'
import {
  DIAGRAM_TOKENS,
  type DiagramColors,
  mermaidThemeVariables,
} from '@/components/rendering/mermaid-theme'
import { dueDateColor, getTodayString } from '@/lib/date-utils'
import { EDGE_OPACITY_BASE } from '@/lib/graph-sim-helpers'
import { HIGHLIGHT_COLORS } from '@/lib/highlight-colors'
import { accentInitialFill, accentVar } from '@/lib/space-accent'
import { TAG_COLOR_PRESETS, tagColorStyle } from '@/lib/tag-colors'

type Oklch = readonly [L: number, C: number, h: number]

/** OKLCH (D65) → linear-light sRGB, per the Oklab/CSS Color 4 matrices. */
function oklchToLinearSrgb([L, C, hDeg]: Oklch): [number, number, number] {
  const h = (hDeg * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b

  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3

  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x))

/** WCAG 2.x relative luminance from a linear-light sRGB OKLCH color. */
function relativeLuminance(color: Oklch): number {
  const [r, g, b] = oklchToLinearSrgb(color)
  return 0.2126 * clamp01(r) + 0.7152 * clamp01(g) + 0.0722 * clamp01(b)
}

/** WCAG 2.x contrast ratio between two OKLCH colors. */
function contrastRatio(fg: Oklch, bg: Oklch): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const AA_NORMAL = 4.5
/** WCAG 1.4.11 minimum for a non-text indicator such as the focus ring. */
const NON_TEXT = 3

describe('theme OKLCH contrast (WCAG AA)', () => {
  it('reproduces a known WCAG ratio (sanity-checks the math)', () => {
    // Pure black on pure white is exactly 21:1.
    expect(contrastRatio([0, 0, 0], [1, 0, 0])).toBeCloseTo(21, 1)
    // The pre-fix --primary pair (L 0.55) was the documented 4.09:1 failure.
    expect(contrastRatio([0.911, 0.04, 84.583], [0.55, 0.188, 28.71])).toBeCloseTo(4.09, 1)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Documented ratios: the block below parses the OKLCH declarations out of
// `src/index.css` per theme selector and asserts the contrast its comments
// document.
// ─────────────────────────────────────────────────────────────────────────

const CSS_SOURCE = readAppCss()

/** `read`, asked once for each argument: thousands of cases read the same few blocks. */
function once<T>(read: (key: string) => T): (key: string) => T {
  const known = new Map<string, T>()
  return (key) => {
    if (!known.has(key)) known.set(key, read(key))
    return known.get(key) as T
  }
}

/**
 * Slice the declaration body of a top-level theme selector (`:root`, `.dark`,
 * `.theme-solarized-light`, …) from the stylesheet. Brace-counts from the
 * selector's opening `{` so nested at-rules/blocks don't truncate it early.
 */
const themeBlock = once((selector) => {
  // Anchor on a selector that begins a line so we don't match it inside a
  // descendant rule like `.dark .bg-popover`.
  const re = new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`)
  const m = re.exec(CSS_SOURCE)
  if (!m) throw new Error(`theme selector not found in index.css: ${selector}`)
  return blockBody(CSS_SOURCE, m.index + m[0].length)
})

/** The body of the block whose opening `{` ends just before `start`. */
function blockBody(css: string, start: number): string {
  let depth = 1
  let i = start
  for (; i < css.length && depth > 0; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') depth--
  }
  return css.slice(start, i - 1)
}

/** The last `--token: oklch(...)` declared in `css` (later declarations win). */
function findOklch(css: string, token: string): Oklch | undefined {
  const re = new RegExp(`--${token}\\s*:\\s*oklch\\(\\s*([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)`, 'g')
  let last: Oklch | undefined
  for (const m of css.matchAll(re)) last = [Number(m[1]), Number(m[2]), Number(m[3])]
  return last
}

function readOklch(block: string, token: string): Oklch {
  const value = findOklch(block, token)
  if (!value) throw new Error(`token --${token} (oklch) not found in theme block`)
  return value
}

/**
 * Every rule body inside `@media (prefers-contrast: more)` whose selector list
 * names `selector`, concatenated in source order so `findOklch` sees the
 * cascade winner last.
 */
function highContrastBody(selector: ':root' | ':root:not(.dark)' | '.dark' | '*'): string {
  const css = CSS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')
  let out = ''
  for (const media of css.matchAll(/@media \(prefers-contrast: more\) \{/g)) {
    const body = blockBody(css, media.index + media[0].length)
    for (const rule of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if ((rule[1] ?? '').split(',').some((s) => s.trim() === selector)) out += rule[2]
    }
  }
  return out
}

// Each entry mirrors a contrast guarantee asserted in an index.css comment.
const DOCUMENTED_GUARANTEES: ReadonlyArray<{
  name: string
  selector: string
  fg: string
  bg: string
  min: number
  /** Documented ratio from the CSS comment, for a tighter regression bound. */
  documented: number
}> = [
  {
    // index.css :root --primary: ink, "16.6:1"
    name: 'light :root — --primary-foreground on --primary ≈16.59:1',
    selector: ':root',
    fg: 'primary-foreground',
    bg: 'primary',
    min: AA_NORMAL,
    documented: 16.59,
  },
  {
    // index.css .dark --primary: "Ink inverts … 11.8:1"
    name: 'dark .dark — --primary-foreground on --primary ≈11.82:1',
    selector: '.dark',
    fg: 'primary-foreground',
    bg: 'primary',
    min: AA_NORMAL,
    documented: 11.82,
  },
  {
    // index.css :root --ring is var(--primary): "16.8:1 on --background"
    name: 'light :root — --ring (its --primary) on --background ≈16.83:1',
    selector: ':root',
    fg: 'primary',
    bg: 'background',
    min: NON_TEXT,
    documented: 16.83,
  },
  {
    // index.css .dark --ring is var(--primary): "12.1:1 on --background"
    name: 'dark .dark — --ring (its --primary) on --background ≈12.06:1',
    selector: '.dark',
    fg: 'primary',
    bg: 'background',
    min: NON_TEXT,
    documented: 12.06,
  },
  {
    // index.css .theme-solarized-dark: 0.71 "clears 4.5:1 on every surface it sits on"
    name: 'Solarized Dark — --muted-foreground on --popover ≈5.8:1',
    selector: '.theme-solarized-dark',
    fg: 'muted-foreground',
    bg: 'popover',
    min: AA_NORMAL,
    documented: 5.81,
  },
  {
    // index.css .theme-one-dark-pro: "clears 4.5:1 on every surface it sits on"
    name: 'One Dark Pro — --muted-foreground on --popover ≈5.9:1',
    selector: '.theme-one-dark-pro',
    fg: 'muted-foreground',
    bg: 'popover',
    min: AA_NORMAL,
    documented: 5.9,
  },
  {
    // index.css .theme-solarized-light --muted-foreground: "5.9:1 on --background"
    name: 'Solarized Light — --muted-foreground on --background ≈5.94:1',
    selector: '.theme-solarized-light',
    fg: 'muted-foreground',
    bg: 'background',
    min: AA_NORMAL,
    documented: 5.94,
  },
]

describe('documented CSS contrast guarantees hold in src/index.css (#1684)', () => {
  it('the parser locates a known token and theme block', () => {
    // --background in :root is warm stone; a smoke test that the
    // brace-matching slice + token regex agree with the live stylesheet.
    expect(readOklch(themeBlock(':root'), 'background')).toEqual([0.99, 0.004, 70])
  })

  it.each(DOCUMENTED_GUARANTEES)(
    '$name (parsed from index.css)',
    ({ selector, fg, bg, min, documented }) => {
      const block = themeBlock(selector)
      const ratio = contrastRatio(readOklch(block, fg), readOklch(block, bg))
      // Hard floor: never regress below the WCAG minimum the comment promises.
      expect(ratio).toBeGreaterThanOrEqual(min)
      // Soft bound: stay within tolerance of the ratio the comment documents,
      // so a token tweak that changes the real contrast trips this test.
      expect(ratio).toBeCloseTo(documented, 1)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// Focus ring, chips, hover surfaces and graph nodes in every theme.
//
// Each token resolves through the cascade the page sees: a `prefers-contrast:
// more` override first (a `*` rule sets the token on every element below the
// root, so it beats the inherited theme value; the `:root`, `:root:not(.dark)`
// and `.dark` rules come later in index.css than every theme block), then the theme's own block, then
// `.dark` for the dark themes (`useTheme` sets both classes), then `:root`.
// ─────────────────────────────────────────────────────────────────────────

interface Theme {
  theme: string
  selector: string
  dark: boolean
  /** The hue of a look's links, blue in Spore print, violet and teal in the others. */
  linkHue?: number
  /** The block that sets tokens anew for what stands on its sidebar. */
  sidebar?: string
  /** The look's own block, under that one (`on`). */
  under?: string
}

const BASE_THEMES: readonly Theme[] = [
  { theme: 'Light', selector: ':root', dark: false },
  { theme: 'Dark', selector: '.dark', dark: true },
  { theme: 'Solarized Light', selector: '.theme-solarized-light', dark: false },
  { theme: 'Solarized Dark', selector: '.theme-solarized-dark', dark: true },
  { theme: 'Dracula', selector: '.theme-dracula', dark: true },
  { theme: 'One Dark Pro', selector: '.theme-one-dark-pro', dark: true },
]

const RED_SIDEBAR = ":where([data-look='fly-agaric']) [data-sidebar='sidebar']"

/** Light and Dark in each look but Plain, which is `BASE_THEMES`'. */
const LOOK_THEMES: readonly Theme[] = [
  { name: 'Spore print', look: 'spore', lightLink: 252, darkLink: 252 },
  { name: 'Fly agaric', look: 'fly-agaric', lightLink: 300, darkLink: 300, sidebar: RED_SIDEBAR },
  { name: 'Foxfire', look: 'foxfire', lightLink: 195, darkLink: 185 },
].flatMap(({ name, look, lightLink, darkLink, ...surface }) => [
  {
    theme: `${name} Light`,
    selector: `:is(:root, .theme-light):where([data-look='${look}']:not(.dark))`,
    dark: false,
    linkHue: lightLink,
    ...surface,
  },
  {
    theme: `${name} Dark`,
    selector: `.dark:where([data-look='${look}'])`,
    dark: true,
    linkHue: darkLink,
    ...surface,
  },
])

const THEMES = [...BASE_THEMES, ...LOOK_THEMES]

const HIGH_CONTRAST_ROOT = highContrastBody(':root')
const HIGH_CONTRAST_LIGHT = highContrastBody(':root:not(.dark)')
const HIGH_CONTRAST_DARK = highContrastBody('.dark')
const HIGH_CONTRAST_EVERY_ELEMENT = highContrastBody('*')

/** The tokens that follow another one in every theme; no theme sets them itself. */
const FOLLOWERS = '.theme-light'

function cascade(theme: Theme, highContrast: boolean): string[] {
  const highContrastLayers = theme.dark
    ? [HIGH_CONTRAST_EVERY_ELEMENT, HIGH_CONTRAST_DARK, HIGH_CONTRAST_ROOT]
    : [HIGH_CONTRAST_EVERY_ELEMENT, HIGH_CONTRAST_LIGHT, HIGH_CONTRAST_ROOT]
  return [
    ...(highContrast ? highContrastLayers : []),
    // More contrast shows Plain.
    ...(highContrast && theme.linkHue !== undefined ? [] : [themeBlock(theme.selector)]),
    ...(theme.under ? [themeBlock(theme.under)] : []),
    ...(theme.dark ? [themeBlock('.dark')] : []),
    themeBlock(':root'),
    themeBlock(FOLLOWERS),
  ]
}

/** `theme` as it is on `bg`: the sidebar's tokens where a look gives it its own. */
function on(bg: string, theme: Theme, highContrast: boolean): Theme {
  if (highContrast || theme.sidebar === undefined || !bg.startsWith('sidebar')) return theme
  return { ...theme, selector: theme.sidebar, under: theme.selector }
}

/** A wash (`--chip`) is taken over `ground`, the page unless the caller says. */
function resolveToken(theme: Theme, highContrast: boolean, token: string, ground?: Oklch): Oklch {
  const css = resolveDeclaration(theme, highContrast, token)
  const under = css.includes('transparent')
    ? (ground ?? resolveToken(theme, highContrast, 'background'))
    : ground
  return evaluate(css, (name) => resolveToken(theme, highContrast, name, ground), under)
}

/**
 * A colour the stylesheet or an inline style spells, in OKLCH. `transparent`
 * stands for the surface under a translucent fill, which `ground` gives.
 */
function evaluate(css: string, token: (name: string) => Oklch, ground?: Oklch): Oklch {
  if (/^[\d.]+$/.test(css)) return [Number(css), 0, 0]
  if (css === 'black') return [0, 0, 0]
  if (css === 'white') return [1, 0, 0]
  if (css === 'transparent' && ground) return ground
  const oklch = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(css)
  if (oklch) return [Number(oklch[1]), Number(oklch[2]), Number(oklch[3])]
  const name = /^var\(--([\w-]+)(?:, .+)?\)$/.exec(css)?.[1]
  if (name !== undefined) return token(name)
  // A tag's text (`tagColorStyle`): a colour, no darker than a token's lightness.
  const lifted = /^oklch\(from (.+) max\(l, var\(--([\w-]+)\)\) c h\)$/.exec(css)
  if (lifted) {
    const [L, C, h] = evaluate(lifted[1] ?? '', token, ground)
    return [Math.max(L, token(lifted[2] ?? '')[0]), C, h]
  }
  const mixed = /^color-mix\(in oklab, (.+) (\d+)%, (.+)\)$/.exec(css)
  if (mixed) {
    const [a, b] = [mixed[1] ?? '', mixed[3] ?? ''].map((part) => evaluate(part, token, ground))
    if (a && b) return mixOklab(a, Number(mixed[2]) / 100, b)
  }
  throw new Error(`not a colour this suite reads: ${css}`)
}

/** `color-mix(in oklab, a share, b)`, back in OKLCH. */
function mixOklab(a: Oklch, share: number, b: Oklch): Oklch {
  const lab = ([L, C, h]: Oklch) => {
    const rad = (h * Math.PI) / 180
    return [L, C * Math.cos(rad), C * Math.sin(rad)] as const
  }
  const [la, aa, ba] = lab(a)
  const [lb, ab, bb] = lab(b)
  const mix = (x: number, y: number) => share * x + (1 - share) * y
  const [L, A, B] = [mix(la, lb), mix(aa, ab), mix(ba, bb)]
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180) / Math.PI]
}

/** The raw value of the cascade-winning `--token` declaration, oklch() or not. */
function resolveDeclaration(theme: Theme, highContrast: boolean, token: string): string {
  for (const css of cascade(theme, highContrast)) {
    const values = [...css.matchAll(new RegExp(`--${token}\\s*:\\s*([^;]+);`, 'g'))]
    const last = values.at(-1)?.[1]
    if (last !== undefined) return last.trim()
  }
  throw new Error(`--${token} is not declared for ${theme.theme}`)
}

const CALLOUTS = ['alert-info', 'alert-warning', 'alert-tip', 'alert-error', 'alert-note']

const THEME_PAIRS: ReadonlyArray<{ pair: string; fg: string; bg: string; min: number }> = [
  { pair: 'focus ring on the page', fg: 'ring', bg: 'background', min: NON_TEXT },
  { pair: 'focus ring in the sidebar', fg: 'ring', bg: 'sidebar', min: NON_TEXT },
  { pair: 'focus ring on the active nav row', fg: 'ring', bg: 'sidebar-accent', min: NON_TEXT },
  // --brand is inherited from :root / .dark by every theme.
  {
    pair: 'brand mark label (capture button)',
    fg: 'brand-foreground',
    bg: 'brand',
    min: AA_NORMAL,
  },
  // Every theme: Button and Badge paint the fill opaque in dark themes too.
  {
    pair: 'destructive button label',
    fg: 'destructive-foreground',
    bg: 'destructive',
    min: AA_NORMAL,
  },
  { pair: 'P1 chip', fg: 'priority-urgent-foreground', bg: 'priority-urgent', min: AA_NORMAL },
  { pair: 'P2 chip', fg: 'priority-high-foreground', bg: 'priority-high', min: AA_NORMAL },
  { pair: 'P3 chip', fg: 'priority-normal-foreground', bg: 'priority-normal', min: AA_NORMAL },
  // Also every scheduled date: colour is for urgency.
  { pair: 'future due chip', fg: 'chip-foreground', bg: 'chip', min: AA_NORMAL },
  { pair: 'today due chip', fg: 'date-due-foreground', bg: 'date-due', min: AA_NORMAL },
  {
    pair: 'search match',
    fg: 'status-pending-foreground',
    bg: 'status-pending',
    min: AA_NORMAL,
  },
  { pair: 'overdue due chip', fg: 'alert-error-foreground', bg: 'alert-error', min: AA_NORMAL },
  // The Due panel's Overdue heading is text on the page, not a card.
  {
    pair: 'overdue heading',
    fg: 'alert-error-foreground',
    bg: 'background',
    min: AA_NORMAL,
  },
  { pair: 'hover / selected surface', fg: 'accent-foreground', bg: 'accent', min: AA_NORMAL },
  // Graph nodes are the buttons you pick out; the accent marks the current page.
  { pair: 'graph node', fg: 'graph-node', bg: 'background', min: NON_TEXT },
  { pair: 'graph current-page accent', fg: 'graph-accent', bg: 'background', min: NON_TEXT },
  // Journal pages are a kind of their own.
  { pair: 'graph journal node', fg: 'graph-journal', bg: 'background', min: NON_TEXT },
  // The selected tab's bar, on the document tab bar and every tab strip.
  { pair: 'selected tab bar', fg: 'tab-indicator', bg: 'background', min: NON_TEXT },
  // Query builder and Pair device put a tab strip on a dialog.
  { pair: 'selected tab bar in a dialog', fg: 'tab-indicator', bg: 'popover', min: NON_TEXT },
  // The checked ToggleGroup segment: its outline against the track and the
  // unchecked segments, and against its own fill.
  {
    pair: 'checked segment outline on the track',
    fg: 'foreground',
    bg: 'background',
    min: NON_TEXT,
  },
  { pair: 'checked segment outline on its fill', fg: 'foreground', bg: 'secondary', min: NON_TEXT },
  // Unchecked labels are muted, so the track stays --background.
  {
    pair: 'unchecked segment label on the track',
    fg: 'muted-foreground',
    bg: 'background',
    min: AA_NORMAL,
  },
  {
    pair: 'sidebar hover / active item',
    fg: 'sidebar-accent-foreground',
    bg: 'sidebar-accent',
    min: AA_NORMAL,
  },
  ...['keyword', 'string', 'number', 'title', 'type'].map((part) => ({
    pair: `code, a ${part}`,
    fg: `syntax-${part}`,
    bg: 'muted',
    min: AA_NORMAL,
  })),
  // Muted text on the surfaces it sits on.
  { pair: 'muted text / code comment', fg: 'muted-foreground', bg: 'muted', min: AA_NORMAL },
  { pair: 'muted text on hover', fg: 'muted-foreground', bg: 'accent', min: AA_NORMAL },
  { pair: 'muted text on secondary', fg: 'muted-foreground', bg: 'secondary', min: AA_NORMAL },
  {
    pair: 'muted text on the active nav row',
    fg: 'muted-foreground',
    bg: 'sidebar-accent',
    min: AA_NORMAL,
  },
  // Body text in a hovered row, a muted panel and each callout, and muted text in one.
  ...['accent', 'muted', ...CALLOUTS].map((bg) => ({
    pair: `body text on --${bg}`,
    fg: 'foreground',
    bg,
    min: AA_NORMAL,
  })),
  ...CALLOUTS.map((bg) => ({
    pair: `muted text on --${bg}`,
    fg: 'muted-foreground',
    bg,
    min: AA_NORMAL,
  })),
  // A menu's Delete row, at rest and under the cursor.
  ...['popover', 'accent', 'muted'].map((bg) => ({
    pair: `destructive text on --${bg}`,
    fg: 'destructive',
    bg,
    min: AA_NORMAL,
  })),
  // A `link` button is text in --primary, in Pair device on a dialog.
  ...['background', 'card', 'popover'].map((bg) => ({
    pair: `link button on --${bg}`,
    fg: 'primary',
    bg,
    min: AA_NORMAL,
  })),
  // `Badge`'s `metadata` tone: a type label or a count in a list's card.
  { pair: 'type label on a list card', fg: 'muted-foreground', bg: 'card', min: AA_NORMAL },
  // A callout's label and icon on its tinted fill.
  { pair: 'callout info label', fg: 'alert-info-foreground', bg: 'alert-info', min: AA_NORMAL },
  {
    pair: 'callout warning label',
    fg: 'alert-warning-foreground',
    bg: 'alert-warning',
    min: AA_NORMAL,
  },
  { pair: 'callout tip label', fg: 'alert-tip-foreground', bg: 'alert-tip', min: AA_NORMAL },
  { pair: 'callout error label', fg: 'alert-error-foreground', bg: 'alert-error', min: AA_NORMAL },
  { pair: 'callout note label', fg: 'alert-note-foreground', bg: 'alert-note', min: AA_NORMAL },
  {
    pair: 'a property change in History',
    fg: 'alert-warning-foreground',
    bg: 'muted',
    min: AA_NORMAL,
  },
  { pair: 'something created in History', fg: 'alert-tip-foreground', bg: 'muted', min: AA_NORMAL },
  { pair: 'an edit in History', fg: 'alert-info-foreground', bg: 'muted', min: AA_NORMAL },
  // The check glyph on a completed task's filled box.
  { pair: 'DONE check mark', fg: 'task-done-foreground', bg: 'task-done', min: NON_TEXT },
  // The sync dot on the phone header's drawer button.
  { pair: 'sync dot, idle', fg: 'sync-idle', bg: 'background', min: NON_TEXT },
  { pair: 'sync dot, syncing', fg: 'sync-active', bg: 'background', min: NON_TEXT },
]

const CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    THEME_PAIRS.map(({ pair, fg, bg, min }) => ({
      pair,
      fg,
      bg,
      min,
      theme,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
      highContrast,
    })),
  ),
)

describe('focus ring, chips, hover surfaces and graph nodes clear WCAG in every theme', () => {
  it('the high-contrast reader finds the overrides, not the base theme', () => {
    // Without this, a parser that found nothing would re-measure the base
    // theme under every "(high contrast)" label and pass.
    expect(readOklch(HIGH_CONTRAST_LIGHT, 'accent-blue')).not.toEqual(
      readOklch(themeBlock(':root'), 'accent-blue'),
    )
    expect(readOklch(HIGH_CONTRAST_ROOT, 'status-active')).not.toEqual(
      readOklch(themeBlock(':root'), 'status-active'),
    )
    expect(readOklch(HIGH_CONTRAST_DARK, 'status-active')).not.toEqual(
      readOklch(themeBlock('.dark'), 'status-active'),
    )
  })

  it('index.css paints the ring opaque, which the ring ratios assume', () => {
    // A `ring-ring/50` composites toward the page: 2.6:1 in light.
    expect(CSS_SOURCE).not.toMatch(/ring-ring\/\d/)
  })

  it.each(CASES)('$label — $pair', ({ theme, highContrast, fg, bg, min }) => {
    expect(tokenRatio(theme, highContrast, fg, bg)).toBeGreaterThanOrEqual(min)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// A graph link, a hairline drawn see-through over the page.
// ─────────────────────────────────────────────────────────────────────────

/** Luminance of `fg` at `opacity` over `bg`, blended in sRGB as the browser does. */
function blendedLuminance(fg: Oklch, opacity: number, bg: Oklch): number {
  const encode = (x: number) =>
    x <= 0.0031308 ? 12.92 * x : 1.055 * clamp01(x) ** (1 / 2.4) - 0.055
  const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
  const [r, g, b] = [oklchToLinearSrgb(fg), oklchToLinearSrgb(bg)]
    .map((c) => c.map((x) => encode(clamp01(x))))
    .reduce((over, under) => over.map((x, i) => opacity * x + (1 - opacity) * (under[i] ?? 0)))
  return 0.2126 * decode(r ?? 0) + 0.7152 * decode(g ?? 0) + 0.0722 * decode(b ?? 0)
}

describe('a graph link with one reference shows, and stays under its nodes (#7595)', () => {
  it.each(THEMES)('$theme', (theme) => {
    const page = resolveToken(theme, false, 'background')
    const edge = resolveToken(theme, false, 'graph-node')
    const [link, ground] = [
      blendedLuminance(edge, EDGE_OPACITY_BASE, page),
      relativeLuminance(page),
    ]
    const ratio = (Math.max(link, ground) + 0.05) / (Math.min(link, ground) + 0.05)
    expect(ratio).toBeGreaterThanOrEqual(1.9)
    expect(ratio).toBeLessThan(NON_TEXT)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Two class spellings the app source never uses. A focus ring at an alpha
// composites toward the page and fails 3:1: `focus-ring-visible`
// paints it opaque. `[@media(pointer:coarse)]` matches a mouse the desktop app
// reports as coarse: `coarse:` follows the platform's touch signal.
// ─────────────────────────────────────────────────────────────────────────

const SRC_ROOT = resolve(process.cwd(), 'src')
const APP_SOURCES = readdirSync(SRC_ROOT, { recursive: true, encoding: 'utf8' }).filter(
  (rel) => /\.tsx?$/.test(rel) && !rel.includes('__tests__') && !/\.test\.tsx?$/.test(rel),
)

const BANNED_CLASSES = [
  {
    spelling: 'focus ring at an alpha',
    pattern: /focus[\w-]*:ring-ring\/\d/,
    fix: 'paint the focus ring with focus-ring-visible',
  },
  {
    spelling: '[@media(pointer:coarse)]',
    pattern: /\[@media\(pointer:coarse\)\]/,
    fix: 'use the coarse: variant',
  },
]

describe('the app source spells no banned class', () => {
  it.each(BANNED_CLASSES)('no $spelling', ({ pattern, fix }) => {
    // A walk that found nothing would pass every pattern.
    expect(APP_SOURCES).toContain(join('components', 'ui', 'button.tsx'))
    const hits = APP_SOURCES.flatMap((rel) =>
      readFileSync(join(SRC_ROOT, rel), 'utf8')
        .split('\n')
        .flatMap((line, i) => (pattern.test(line) ? [`src/${rel}:${i + 1}`] : [])),
    )
    expect(hits, fix).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Priority is its own scale: solid P1, tinted P2, neutral P3, all in
// ink, so no level shares a hue with overdue and destructive (red), due today
// (amber), in progress and focus (blue) or the search match (yellow).
// ─────────────────────────────────────────────────────────────────────────

const THEME_CASES = [false, true].flatMap((highContrast) =>
  THEMES.map((theme) => ({
    theme,
    highContrast,
    label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
  })),
)

/** WCAG ratio of two tokens as `theme` resolves them. */
function tokenRatio(theme: Theme, highContrast: boolean, fg: string, bg: string): number {
  const there = on(bg, theme, highContrast)
  return contrastRatio(resolveToken(there, highContrast, fg), resolveToken(there, highContrast, bg))
}

/** The tokens `dueDateColor` paints a date due today with (`bg-x text-x-foreground`). */
const DUE_TODAY = [...dueDateColor(getTodayString()).matchAll(/(?:bg|text)-([\w-]+)/g)].map(
  (m) => m[1] ?? '',
)

const DARK_THEME_CASES = THEME_CASES.filter(({ theme }) => theme.dark)

describe('text and surfaces keep their order in every theme', () => {
  // Below about 1.4 a side note reads as loud as the text it annotates.
  it.each(THEME_CASES)('$label — body text beats muted text by 1.4', ({ theme, highContrast }) => {
    const body = tokenRatio(theme, highContrast, 'foreground', 'background')
    const muted = tokenRatio(theme, highContrast, 'muted-foreground', 'background')
    expect(body / muted).toBeGreaterThanOrEqual(1.4)
  })

  it.each(
    THEMES.flatMap((theme) =>
      [
        'foreground',
        'muted-foreground',
        // A look has no colours of its own for these, and more contrast shows Plain's page.
        ...(theme.linkHue === undefined ? TAG_COLOR_PRESETS.map(({ value }) => value) : []),
      ].map((token) => ({ theme, token, label: theme.theme })),
    ),
  )('$label — more contrast never lowers --$token on the page', ({ theme, token }) => {
    expect(tokenRatio(theme, true, token, 'background')).toBeGreaterThanOrEqual(
      tokenRatio(theme, false, token, 'background'),
    )
  })

  it.each(THEME_CASES)(
    '$label — a chip due today stands off the page at least as far as a plain one',
    ({ theme, highContrast }) => {
      expect(
        tokenRatio(theme, highContrast, DUE_TODAY[0] ?? '', 'background'),
      ).toBeGreaterThanOrEqual(tokenRatio(theme, highContrast, 'secondary', 'background'))
    },
  )
})

// Light's own pale callouts are as light as a look's tinted page, where they read as holes.
it.each(LOOK_THEMES.filter(({ dark }) => !dark))(
  '$theme — every callout is darker than the page it stands on',
  (theme) => {
    for (const callout of CALLOUTS) {
      expect(tokenRatio(theme, false, 'background', callout), callout).toBeGreaterThanOrEqual(1.1)
      expect(relativeLuminance(resolveToken(theme, false, callout))).toBeLessThan(
        relativeLuminance(resolveToken(theme, false, 'background')),
      )
    }
  },
)

// ─────────────────────────────────────────────────────────────────────────
// Edges on a dark popover or card: its surface is a step lighter than the page,
// which the page's own hairlines sink into. A field there fills with `bg-input/30`.
// ─────────────────────────────────────────────────────────────────────────

type Surface = 'popover' | 'card'

function edgeOn(
  surface: Surface,
  theme: Theme,
  highContrast: boolean,
  token: 'border' | 'input',
): Oklch {
  const css = highContrast
    ? HIGH_CONTRAST_EVERY_ELEMENT
    : themeBlock(`:where(.dark .bg-${surface})`)
  const value = new RegExp(`--${token}: ([^;]+);`).exec(css)?.[1] ?? ''
  return evaluate(value, (name) => resolveToken(theme, highContrast, name))
}

describe.each(['popover', 'card'] as const)('a dark %s shows its borders and fields', (ground) => {
  it.each(DARK_THEME_CASES)('$label — borders and field outlines', ({ theme, highContrast }) => {
    const surface = resolveToken(theme, highContrast, ground)
    for (const token of ['border', 'input'] as const) {
      expect(
        contrastRatio(edgeOn(ground, theme, highContrast, token), surface),
      ).toBeGreaterThanOrEqual(1.5)
    }
  })

  it.each(DARK_THEME_CASES.filter(({ highContrast }) => !highContrast))(
    '$label — a placeholder on the fill',
    ({ theme }) => {
      const surface = resolveToken(theme, false, ground)
      const fill = mixOklab(edgeOn(ground, theme, false, 'input'), 0.3, surface)
      expect(
        contrastRatio(resolveToken(theme, false, 'muted-foreground'), fill),
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// A tag chip's text on its tint, and the white initial on a space's colour,
// measured from the inline styles the app writes.
// ─────────────────────────────────────────────────────────────────────────

const TAG_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  ...TAG_COLOR_PRESETS.map(({ name, value }) => ({ name, color: accentVar(value) })),
  { name: 'custom white', color: 'white' },
  { name: 'custom black', color: 'black' },
  { name: 'custom navy', color: 'oklch(0.27 0.19 264)' },
  { name: 'custom yellow', color: 'oklch(0.968 0.211 109.8)' },
  { name: 'custom magenta', color: 'oklch(0.702 0.322 328.4)' },
]

describe('a tag or space colour keeps its text readable in every theme', () => {
  it.each(
    THEME_CASES.flatMap((c) =>
      TAG_COLORS.map(({ name, color }) => ({
        theme: c.theme,
        highContrast: c.highContrast,
        label: c.label,
        name,
        color,
      })),
    ),
  )('$label — $name tag chip', ({ theme, highContrast, color }) => {
    const style = tagColorStyle('any')
    const token = (name: string): Oklch =>
      name === 'tag-color' ? evaluate(color, token) : resolveToken(theme, highContrast, name)
    for (const surface of ['background', 'card', 'popover']) {
      const fill = evaluate(style?.backgroundColor ?? '', token, token(surface))
      expect(contrastRatio(evaluate(style?.color ?? '', token), fill)).toBeGreaterThanOrEqual(
        AA_NORMAL,
      )
    }
  })

  it.each(
    THEME_CASES.flatMap((c) =>
      [...TAG_COLOR_PRESETS.map(({ value }) => value), null].map((value) => ({
        theme: c.theme,
        highContrast: c.highContrast,
        label: c.label,
        value,
      })),
    ),
  )('$label — white initial on $value', ({ theme, highContrast, value }) => {
    const fill = evaluate(accentInitialFill(value), (name) =>
      resolveToken(theme, highContrast, name),
    )
    expect(contrastRatio([1, 0, 0], fill)).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// The series colours of a Mermaid diagram: text on a tinted slice or section,
// a branch's line on the page, its label on it, and a slice's outline.
// ─────────────────────────────────────────────────────────────────────────

const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const hexRatio = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

const toHex = (color: Oklch): string =>
  `#${oklchToLinearSrgb(color)
    .map((v) => {
      const s = clamp01(v)
      const encoded = s <= 0.0031308 ? s * 12.92 : 1.055 * s ** (1 / 2.4) - 0.055
      return Math.round(encoded * 255)
        .toString(16)
        .padStart(2, '0')
    })
    .join('')}`

describe('a diagram’s slices, sections and branches read in every theme', () => {
  it.each(THEME_CASES)('$label', ({ theme, highContrast }) => {
    const colors = Object.fromEntries(
      Object.entries(DIAGRAM_TOKENS).map(([key, name]) => [
        key,
        toHex(resolveToken(theme, highContrast, name.slice(2))),
      ]),
    ) as DiagramColors
    const vars = mermaidThemeVariables(colors, theme.dark, 'Inter')
    const v = (name: string) => String(vars[name])
    for (let i = 0; i < 12; i++) {
      expect(hexRatio(colors.text, v(`pie${i + 1}`))).toBeGreaterThanOrEqual(AA_NORMAL)
      expect(hexRatio(colors.text, v(`cScale${i}`))).toBeGreaterThanOrEqual(AA_NORMAL)
    }
    for (let i = 0; i < 8; i++) {
      expect(hexRatio(v(`git${i}`), colors.background)).toBeGreaterThanOrEqual(NON_TEXT)
      expect(hexRatio(v('branchLabelColor'), v(`git${i}`))).toBeGreaterThanOrEqual(AA_NORMAL)
    }
    expect(hexRatio(v('pieStrokeColor'), colors.background)).toBeGreaterThanOrEqual(NON_TEXT)
  })
})

describe('a neutral chip shows on a hovered row (#7602)', () => {
  const CHIP_EDGE = 1.12
  const ROWS = [
    ['accent', 0.5],
    ['muted', 0.5],
    ['accent', 1],
  ] as const
  it.each(
    THEME_CASES.flatMap(({ label, theme, highContrast }) =>
      ROWS.map(([hover, share]) => ({ label, theme, highContrast, hover, share })),
    ),
  )('$label — on $hover at $share', ({ theme, highContrast, hover, share }) => {
    const page = resolveToken(theme, highContrast, 'background')
    const row = mixOklab(resolveToken(theme, highContrast, hover), share, page)
    const chip = resolveToken(theme, highContrast, 'chip', row)
    expect(contrastRatio(chip, row)).toBeGreaterThanOrEqual(CHIP_EDGE)
    const text = resolveToken(theme, highContrast, 'chip-foreground')
    expect(contrastRatio(text, chip)).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})

describe('selected body text shows and stays readable (#7602)', () => {
  const share = Number(
    /::selection \{\s*background-color: color-mix\(in oklab, var\(--primary\) (\d+)%/.exec(
      CSS_SOURCE,
    )?.[1],
  )
  it.each(THEME_CASES)('$label', ({ theme, highContrast }) => {
    const page = resolveToken(theme, highContrast, 'background')
    const selected = mixOklab(resolveToken(theme, highContrast, 'primary'), share / 100, page)
    expect(contrastRatio(selected, page)).toBeGreaterThanOrEqual(1.3)
    const text = resolveToken(theme, highContrast, 'foreground')
    expect(contrastRatio(text, selected)).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})

describe('priority is an ink scale apart from every status hue (#7040)', () => {
  it.each(THEME_CASES)(
    '$label — P1, P2 and P3 carry no hue and step down from solid',
    ({ theme, highContrast }) => {
      const page = resolveToken(theme, highContrast, 'background')
      const levels = ['priority-urgent', 'priority-high', 'priority-normal'].map((token) =>
        resolveToken(theme, highContrast, token),
      )
      for (const [, chroma] of levels) expect(chroma).toBeLessThanOrEqual(0.04)
      const [p1, p2, p3] = levels.map(([lightness]) => Math.abs(lightness - page[0]))
      expect(p1).toBeGreaterThan(p2 ?? Infinity)
      expect(p2).toBeGreaterThan(p3 ?? Infinity)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// Colour roles stay apart in every theme.
//
// A role is the tokens that paint it (a chip's fill and text); its signature
// is the more chromatic of them, where its hue lives. Two roles that the user
// must tell apart by colour are distinct when one has no hue and the other
// does, or when both have a hue and the hues sit 30° or more apart: the
// collisions #7040 found were 0–15° apart (P2 and the yellow due chip at 90°,
// P1 and overdue at 25°, P3, DOING and focus at 250–265°), while the roles that
// do read apart (done green, in-progress blue, overdue red) sit 60° or more
// apart. "No hue" is chroma 0.04 or less, the ceiling of the warm-stone and
// Solarized base neutrals. Brand and destructive keep one red, so they are
// told apart by lightness: 0.08 or more, four OKLab just-noticeable steps
// (~0.02 each). The dark popover sits 0.03 or more above the card it opens
// over, the order of the step between the dark surfaces (page to card 0.045).
// ─────────────────────────────────────────────────────────────────────────

const NO_HUE = 0.04
const MIN_HUE_GAP = 30
const MIN_LIGHTNESS_GAP = 0.08
const MIN_SURFACE_STEP = 0.03

const HUE_ROLES = {
  P1: ['priority-urgent', 'priority-urgent-foreground'],
  P2: ['priority-high', 'priority-high-foreground'],
  P3: ['priority-normal', 'priority-normal-foreground'],
  overdue: ['alert-error', 'alert-error-foreground'],
  destructive: ['destructive'],
  'due today': DUE_TODAY,
  // A scheduled chip is neutral; these paint the Month and date-picker dots.
  scheduled: ['date-scheduled', 'date-scheduled-foreground'],
  'DOING / in progress': ['status-active', 'status-active-foreground'],
  'focus ring': ['ring'],
  // Month's today disc (`MonthlyDayCell`) and the date picker's outline are ink.
  today: ['foreground'],
  brand: ['brand'],
} as const satisfies Record<string, readonly string[]>

type HueRole = keyof typeof HUE_ROLES

const HUE_PAIRS: ReadonlyArray<readonly [HueRole, HueRole]> = [
  ['P1', 'overdue'],
  ['P1', 'destructive'],
  ['P2', 'due today'],
  ['due today', 'overdue'],
  ['scheduled', 'due today'],
  ['P3', 'DOING / in progress'],
  ['P3', 'focus ring'],
  ['today', 'brand'],
  ['today', 'destructive'],
]

function signature(theme: Theme, highContrast: boolean, role: HueRole): Oklch {
  const colors = HUE_ROLES[role].map((token) => resolveToken(theme, highContrast, token))
  return colors.reduce((a, b) => (b[1] > a[1] ? b : a))
}

function hueGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return Math.min(d, 360 - d)
}

const ROLE_CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    HUE_PAIRS.map(([a, b]) => ({
      a,
      b,
      theme,
      highContrast,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
    })),
  ),
)

describe('colour roles stay distinguishable in every theme (#7040)', () => {
  it('reads the due-today tokens from dueDateColor', () => {
    expect(DUE_TODAY).toHaveLength(2)
  })

  it.each(ROLE_CASES)('$label — $a vs $b', ({ a, b, theme, highContrast }) => {
    const [, chromaA, hueA] = signature(theme, highContrast, a)
    const [, chromaB, hueB] = signature(theme, highContrast, b)
    const huedA = chromaA > NO_HUE
    const huedB = chromaB > NO_HUE
    if (!huedA && !huedB && (a === 'focus ring' || b === 'focus ring')) {
      // An ink ring (the default themes) is told from a neutral chip's fill by
      // lightness, as brand is from destructive.
      const [lightA] = resolveToken(theme, highContrast, HUE_ROLES[a][0])
      const [lightB] = resolveToken(theme, highContrast, HUE_ROLES[b][0])
      expect(Math.abs(lightA - lightB)).toBeGreaterThanOrEqual(MIN_LIGHTNESS_GAP - 1e-9)
      return
    }
    // Two neutrals have nothing to tell them apart by colour.
    expect(huedA || huedB, 'one of them carries a hue').toBe(true)
    if (huedA && huedB) expect(hueGap(hueA, hueB)).toBeGreaterThanOrEqual(MIN_HUE_GAP)
  })

  it.each(THEME_CASES)('$label — brand vs destructive by lightness', ({ theme, highContrast }) => {
    const [brand] = resolveToken(theme, highContrast, 'brand')
    const [destructive] = resolveToken(theme, highContrast, 'destructive')
    expect(Math.abs(brand - destructive)).toBeGreaterThanOrEqual(MIN_LIGHTNESS_GAP - 1e-9)
  })

  it('Dark — a popover sits above the card it opens over', () => {
    const dark = { theme: 'Dark', selector: '.dark', dark: true }
    const [popover] = resolveToken(dark, false, 'popover')
    const [card] = resolveToken(dark, false, 'card')
    expect(popover - card).toBeGreaterThanOrEqual(MIN_SURFACE_STEP)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Crimson and muted text in the default themes.
//
// Only Light and Dark: the alternate themes keep their own --destructive and
// --muted-foreground. The destructive label is pinned in every theme above.
// ─────────────────────────────────────────────────────────────────────────

const DEFAULT_THEME_PAIRS = [
  { pair: 'destructive text on the page', fg: 'destructive', bg: 'background' },
  { pair: 'muted text on --muted (tag chip)', fg: 'muted-foreground', bg: 'muted' },
  { pair: 'muted text on the page', fg: 'muted-foreground', bg: 'background' },
  { pair: 'muted text on a hovered row', fg: 'muted-foreground', bg: 'accent' },
] as const

const DEFAULT_CASES = [false, true].flatMap((highContrast) =>
  THEMES.slice(0, 2).flatMap((theme) =>
    DEFAULT_THEME_PAIRS.map(({ pair, fg, bg }) => ({
      pair,
      fg,
      bg,
      theme,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
      highContrast,
    })),
  ),
)

describe('crimson and muted text clears WCAG AA in the default themes (#5332)', () => {
  it.each(DEFAULT_CASES)('$label — $pair', ({ theme, highContrast, fg, bg }) => {
    const ratio = contrastRatio(
      resolveToken(theme, highContrast, fg),
      resolveToken(theme, highContrast, bg),
    )
    expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Icons.
//
// The alternate themes tint the icons in ghost / outline buttons and sidebar
// nav rows from their palette, so each tint must clear 3:1 on every fill those
// icons sit on: the page, a hovered button, the sidebar and the active nav row.
// Light, Dark and high contrast keep ink icons (`currentColor`), whose
// contrast is the foreground's, already pinned above.
// ─────────────────────────────────────────────────────────────────────────

const ICON_GROUNDS = ['background', 'accent', 'sidebar', 'sidebar-accent'] as const

const ICON_CASES = THEMES.slice(2).flatMap((theme) =>
  ICON_GROUNDS.map((bg) => ({ theme, bg, label: theme.theme })),
)

/** Where Light and Dark's own values show: in those two, and in every theme under more contrast. */
const DEFAULT_LOOK_CASES = [
  ...THEMES.slice(0, 2).map((theme) => ({ theme, highContrast: false, label: theme.theme })),
  ...THEMES.map((theme) => ({
    theme,
    highContrast: true,
    label: `${theme.theme} (high contrast)`,
  })),
]

describe('icons clear 3:1 on their fills in every theme (#5368)', () => {
  it.each(ICON_CASES)('$label — --icon on --$bg', ({ theme, bg }) => {
    expect(tokenRatio(theme, false, 'icon', bg)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it.each(DEFAULT_LOOK_CASES)('$label — icons keep their parent ink', ({ theme, highContrast }) => {
    expect(resolveDeclaration(theme, highContrast, 'icon')).toBe('currentColor')
  })
})

describe('an imported theme brings its own colours for code (#7602)', () => {
  it.each([
    '.theme-solarized-light',
    '.theme-solarized-dark',
    '.theme-dracula',
    '.theme-one-dark-pro',
  ])('%s', (selector) => {
    const own = [...themeBlock(selector).matchAll(/--syntax-(\w+): oklch/g)].map((m) => m[1])
    expect(own).toEqual(['keyword', 'string', 'number', 'title', 'type'])
  })
})

describe('code gains contrast when the system asks for more (#7602)', () => {
  it.each(
    THEMES.flatMap((theme) =>
      ['keyword', 'string', 'number', 'title', 'type'].map((part) => ({
        label: `${theme.theme}, a ${part}`,
        theme,
        token: `syntax-${part}`,
      })),
    ),
  )('$label', ({ theme, token }) => {
    expect(tokenRatio(theme, true, token, 'muted')).toBeGreaterThanOrEqual(6)
  })
})

describe('the space switcher has an outline in the sidebar (#7602)', () => {
  it.each(THEME_CASES)('$label', ({ theme, highContrast }) => {
    expect(tokenRatio(theme, highContrast, 'input', 'sidebar')).toBeGreaterThanOrEqual(1.18)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Form-field outlines under "more contrast".
//
// The default outline is a deliberate hairline; a user who asks the OS for
// more contrast must be able to see where an input or select begins.
// ─────────────────────────────────────────────────────────────────────────

describe('form-field outlines clear 3:1 under more contrast in every theme (#6528)', () => {
  it.each(THEMES.map((theme) => ({ theme, label: `${theme.theme} (high contrast)` })))(
    '$label — --input on --background',
    ({ theme }) => {
      const ratio = contrastRatio(
        resolveToken(theme, true, 'input'),
        resolveToken(theme, true, 'background'),
      )
      expect(ratio).toBeGreaterThanOrEqual(NON_TEXT)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// Links.
//
// A web link, a page link and a block reference all take
// `--block-ref-foreground` (`--color-link`), on whatever the note's text sits
// on: the page, a card, a popover's preview, a table's header, the sidebar, a
// hovered row, a callout, and a canvas card in a colour. Light and Dark's pair;
// every theme takes theirs under more contrast, and its own otherwise. The looks'
// own are below, with what else they promise.
// ─────────────────────────────────────────────────────────────────────────

const LINK_CASES = [
  ...DEFAULT_LOOK_CASES,
  ...BASE_THEMES.slice(2).map((theme) => ({ theme, highContrast: false, label: theme.theme })),
]

describe('blue-green links read on every ground (#7593)', () => {
  it.each(LINK_CASES)('$label — link text', ({ theme, highContrast }) => {
    const link = resolveToken(theme, highContrast, 'block-ref-foreground')
    const card = resolveToken(theme, highContrast, 'card')
    const grounds = [
      ...['background', 'card', 'popover', 'muted', 'sidebar', 'accent', ...CALLOUTS].map(
        (bg) => [bg, resolveToken(theme, highContrast, bg)] as const,
      ),
      ...TAG_COLOR_PRESETS.map(({ name }) => {
        const accent = resolveToken(theme, highContrast, `accent-${name}`)
        return [`${name} card`, mixOklab(accent, theme.dark ? 0.09 : 0.2, card)] as const
      }),
    ]
    const unreadable = grounds.flatMap(([bg, ground]) => {
      const ratio = contrastRatio(link, ground)
      return ratio < AA_NORMAL ? [`${bg} ${ratio.toFixed(2)}`] : []
    })
    expect(unreadable).toEqual([])
  })

  // Violet reads as a visited link.
  it.each(DEFAULT_LOOK_CASES)(
    '$label — links and their chip are blue-green',
    ({ theme, highContrast }) => {
      for (const token of ['block-ref-foreground', 'block-ref']) {
        const hue = resolveToken(theme, highContrast, token)[2]
        expect(hue, token).toBeGreaterThan(195)
        expect(hue, token).toBeLessThan(230)
      }
    },
  )
})

describe('the hovered and the open row show on their ground', () => {
  it.each(
    THEME_CASES.flatMap((c) =>
      (
        [
          ['accent', 'background'],
          ['accent', 'card'],
          ['sidebar-accent', 'sidebar'],
        ] as const
      ).map(([fill, ground]) => ({ label: c.label, c, fill, ground })),
    ),
  )('$label — --$fill on --$ground', ({ c: { theme, highContrast }, fill, ground }) => {
    // Solarized Light's sidebar has the faintest of the light ones.
    // More contrast is no step back from the theme's own fill; a look then shows Plain's.
    const own = theme.linkHue === undefined ? tokenRatio(theme, false, fill, ground) : 0
    const least = highContrast ? Math.max(1.24, own) : theme.dark ? 1.14 : 1.08
    expect(tokenRatio(theme, highContrast, fill, ground)).toBeGreaterThanOrEqual(least)
  })

  // A row of a list wears half the fill (`listRowVariants`), which a dark ground swallows sooner.
  it.each(
    THEME_CASES.flatMap(({ label, theme, highContrast }) =>
      ['background', 'card'].map((ground) => ({ label, theme, highContrast, ground })),
    ),
  )('$label — a list’s hovered row on --$ground', ({ theme, highContrast, ground }) => {
    const under = resolveToken(theme, highContrast, ground)
    const row = mixOklab(resolveToken(theme, highContrast, 'accent'), 0.5, under)
    expect(contrastRatio(row, under)).toBeGreaterThanOrEqual(theme.dark ? 1.12 : 1.05)
  })

  // A tab under the mouse wears the same half fill (`tabs.tsx`), its label in full.
  it.each(
    THEME_CASES.flatMap(({ label, theme, highContrast }) =>
      ['background', 'popover'].map((ground) => ({ label, theme, highContrast, ground })),
    ),
  )('$label — a hovered tab’s label on --$ground', ({ theme, highContrast, ground }) => {
    const under = resolveToken(theme, highContrast, ground)
    const fill = mixOklab(resolveToken(theme, highContrast, 'accent'), 0.5, under)
    const word = resolveToken(theme, highContrast, 'foreground')
    expect(contrastRatio(word, fill)).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// The accent (`useAccent`): each of the seven colours over each theme. The
// colour goes in as `--accent-seed`; what is made from it is read out of the two
// `[data-accent]` rules, over the theme's own tokens.
// ─────────────────────────────────────────────────────────────────────────

const ACCENT_CASES = THEMES.flatMap((theme) =>
  TAG_COLOR_PRESETS.map(({ name, value }) => ({
    theme,
    seed: value,
    label: `${theme.theme}, ${name}`,
  })),
)

const ACCENT_ON_DARK_SIDEBAR =
  ".dark:where([data-accent]),\n  :root:where([data-look='fly-agaric'][data-accent])"

function accentToken(theme: Theme, seed: string, token: string): Oklch {
  if (token === 'accent-seed') return resolveToken(theme, false, seed)
  const rules = [
    ...(theme.under ? [themeBlock(theme.selector)] : []),
    ...(theme.selector === '.theme-one-dark-pro'
      ? [themeBlock('.theme-one-dark-pro:where([data-accent])')]
      : []),
    ...(theme.dark || theme.sidebar ? [themeBlock(ACCENT_ON_DARK_SIDEBAR)] : []),
    ...(theme.dark ? [themeBlock('.dark:where([data-accent])')] : []),
    themeBlock(':root:where([data-accent])'),
  ]
  for (const css of rules) {
    const value = new RegExp(`--${token}:\\s*([^;]+);`).exec(css)?.[1]
    if (value !== undefined) return evaluate(value, (name) => accentToken(theme, seed, name))
  }
  return evaluate(
    resolveDeclaration(theme, false, token),
    (name) => accentToken(theme, seed, name),
    resolveToken(theme, false, 'background'),
  )
}

const ACCENT_PAIRS = [
  ...THEME_PAIRS.map(({ fg, bg, min }) => [fg, bg, min] as const),
  ['primary-foreground', 'primary', AA_NORMAL],
  // Links and link-like buttons, on whatever note text sits on.
  ...['background', 'card', 'popover', 'muted', 'sidebar', 'accent', 'sidebar-accent', ...CALLOUTS]
    .concat('block-ref')
    .map((bg) => ['block-ref-foreground', bg, AA_NORMAL] as const),
  ...['background', 'popover', 'muted', 'accent', 'sidebar', 'sidebar-accent'].map(
    (bg) => ['icon', bg, NON_TEXT] as const,
  ),
] as const

const MIN_ACCENT_GAP = 0.035
/** One Dark Pro's own fill in an accent is the faintest, on its popover. */
const MIN_ACCENT_FILL = 1.08
/** Amber's; Light's own fill, without an accent, is 1.14 on its sidebar. */
const MIN_LIGHT_ACCENT_FILL = 1.11

/** Distance in Oklab. */
function distance(a: Oklch, b: Oklch): number {
  const lab = ([L, C, h]: Oklch) => {
    const rad = (h * Math.PI) / 180
    return [L, C * Math.cos(rad), C * Math.sin(rad)] as const
  }
  const [x, y] = [lab(a), lab(b)]
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}

describe('every accent reads in every theme (#7593)', () => {
  it.each(ACCENT_CASES)('$label — text, icons and rings', ({ theme, seed }) => {
    const unreadable = ACCENT_PAIRS.flatMap(([fg, bg, min]) => {
      if (theme.sidebar && fg === 'block-ref-foreground' && bg.startsWith('sidebar')) return []
      const there = on(bg, theme, false)
      const ratio = contrastRatio(accentToken(there, seed, fg), accentToken(there, seed, bg))
      return ratio < min ? [`${fg} on ${bg} ${ratio.toFixed(2)}`] : []
    })
    expect(unreadable).toEqual([])
  })

  it.each(ACCENT_CASES)('$label — a highlighted row shows on its surface', ({ theme, seed }) => {
    const hidden = (
      [
        ['accent', 'background'],
        ['accent', 'card'],
        ['accent', 'popover'],
        ['sidebar-accent', 'sidebar'],
      ] as const
    ).flatMap(([fill, surface]) => {
      const ratio = contrastRatio(accentToken(theme, seed, fill), accentToken(theme, seed, surface))
      return ratio < (theme.dark || theme.sidebar ? MIN_ACCENT_FILL : MIN_LIGHT_ACCENT_FILL)
        ? [`${fill} on ${surface} ${ratio.toFixed(2)}`]
        : []
    })
    expect(hidden).toEqual([])
  })

  // Rose on One Dark Pro's overdue is the closest pair, near two just-noticeable steps.
  it.each(THEMES)('$theme — rose and orange are not overdue, emerald is not done', (theme) => {
    const close = (
      [
        ['accent-rose', 'alert-error-foreground'],
        ['accent-orange', 'alert-error-foreground'],
        ['accent-emerald', 'task-done'],
        ['accent-emerald', 'status-done-foreground'],
      ] as const
    ).flatMap(([seed, status]) => {
      const apart = distance(
        accentToken(theme, seed, 'accent-ink'),
        accentToken(theme, seed, status),
      )
      return apart < MIN_ACCENT_GAP ? [`${seed} and ${status} ${apart.toFixed(3)}`] : []
    })
    expect(close).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Every `--x-foreground` on its `--x`, and the cross pairs no naming rule
// reaches.
//
// The generator reads the token names out of the theme blocks, so a new
// `-foreground` token is measured in every theme without a new row. A pair
// already pinned above, with its own threshold, is not measured twice.
// ─────────────────────────────────────────────────────────────────────────

const CROSS_PAIRS = [
  // `text-primary` links and labels sit on the page.
  { pair: 'primary text on the page', fg: 'primary', bg: 'background', min: AA_NORMAL },
  // `text-destructive` errors inside cards and dialogs.
  { pair: 'destructive text on a card', fg: 'destructive', bg: 'card', min: AA_NORMAL },
  { pair: 'star on the page', fg: 'star', bg: 'background', min: NON_TEXT },
  { pair: 'custom task state dot', fg: 'task-custom', bg: 'background', min: NON_TEXT },
  { pair: '==highlight== text', fg: 'highlight-foreground', bg: 'highlight', min: AA_NORMAL },
  ...HIGHLIGHT_COLORS.map(({ id }) => ({
    pair: `${id} highlight text`,
    fg: 'highlight-foreground',
    bg: `highlight-${id}`,
    min: AA_NORMAL,
  })),
  // History's labels: the neutral chip, its word in the colour of what was done.
  ...['alert-tip-foreground', 'alert-info-foreground', 'op-move', 'alert-warning-foreground'].map(
    (fg) => ({ pair: `History label in --${fg}`, fg, bg: 'muted', min: AA_NORMAL }),
  ),
]

const PINNED = new Set([...THEME_PAIRS, ...CROSS_PAIRS].map(({ fg, bg }) => `${fg} on ${bg}`))

const FOREGROUND_BASES = [
  ...new Set(
    [...THEMES.map(({ selector }) => selector), FOLLOWERS].flatMap((selector) =>
      [...themeBlock(selector).matchAll(/--([\w-]+)-foreground\s*:/g)].map((m) => m[1] ?? ''),
    ),
  ),
]

const GENERATED_PAIRS = FOREGROUND_BASES.map((base) => ({ fg: `${base}-foreground`, bg: base }))
  .filter(({ fg, bg }) => !PINNED.has(`${fg} on ${bg}`))
  .map(({ fg, bg }) => ({ pair: `--${fg} on --${bg}`, fg, bg, min: AA_NORMAL }))

const ALL_PAIR_CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    [...GENERATED_PAIRS, ...CROSS_PAIRS].map(({ pair, fg, bg, min }) => ({
      pair,
      fg,
      bg,
      min,
      theme,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
      highContrast,
    })),
  ),
)

describe('every foreground token clears WCAG on its background in every theme (#6528)', () => {
  it('the generator finds the chip tokens the hand-picked list missed', () => {
    const generated = GENERATED_PAIRS.map(({ fg }) => fg)
    expect(generated).toContain('status-done-foreground')
    expect(generated).toContain('primary-foreground')
    // Pinned above with the 3:1 glyph threshold, so not re-measured at 4.5.
    expect(generated).not.toContain('task-done-foreground')
  })

  it.each(ALL_PAIR_CASES)('$label — $pair', ({ theme, highContrast, fg, bg, min }) => {
    expect(tokenRatio(theme, highContrast, fg, bg)).toBeGreaterThanOrEqual(min)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Canvas cards in a colour.
//
// `CardView` tints a coloured card's surface with its accent, `color-mix(in
// oklab, accent 20%, --card)` in a light theme and 9% in a dark one, and draws
// its edge in the accent towards the text colour, `color-mix(in oklab, accent
// 40%, --foreground)`, or, in a dark theme, in the accent itself. The card's text
// must read on every tint, and the edge must show on the canvas (`--background`).
// ─────────────────────────────────────────────────────────────────────────

const CANVAS_COLOR_CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    TAG_COLOR_PRESETS.map(({ name }) => ({
      theme,
      highContrast,
      name,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
    })),
  ),
)

describe('a canvas card in a colour keeps its text and its edge readable in every theme (#7214)', () => {
  it('mixes as CSS does: none of a colour is the other, all of it is itself', () => {
    expect(mixOklab([0.6, 0.1, 30], 0, [0.2, 0, 0])).toEqual([0.2, 0, 0])
    const [L, C, h] = mixOklab([0.6, 0.1, 30], 1, [0.2, 0, 0])
    expect([L, C, h].map((v) => Number(v.toFixed(9)))).toEqual([0.6, 0.1, 30])
  })

  it.each(CANVAS_COLOR_CASES)(
    '$label — $name: text on the tint',
    ({ theme, highContrast, name }) => {
      const accent = resolveToken(theme, highContrast, `accent-${name}`)
      const surface = mixOklab(
        accent,
        theme.dark ? 0.09 : 0.2,
        resolveToken(theme, highContrast, 'card'),
      )
      const ratio = contrastRatio(resolveToken(theme, highContrast, 'card-foreground'), surface)
      expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL)
    },
  )

  it.each(CANVAS_COLOR_CASES)(
    '$label — $name: edge on the canvas',
    ({ theme, highContrast, name }) => {
      const accent = resolveToken(theme, highContrast, `accent-${name}`)
      const edge = mixOklab(
        accent,
        theme.dark ? 1 : 0.4,
        resolveToken(theme, highContrast, 'foreground'),
      )
      const ratio = contrastRatio(edge, resolveToken(theme, highContrast, 'background'))
      expect(ratio).toBeGreaterThanOrEqual(NON_TEXT)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// What the looks promise: links of their own hue on every ground a note's text sits
// on, and fills that do not vanish on the page, where Light's own pale ones are as
// light as it is.
// ─────────────────────────────────────────────────────────────────────────

describe('a look keeps its links and its pale fills apart from the page (#7594, #7791)', () => {
  it.each(LOOK_THEMES)('$theme — links have their hue and read on every ground', (theme) => {
    const link = resolveToken(theme, false, 'block-ref-foreground')
    expect(hueGap(link[2], theme.linkHue ?? Number.NaN)).toBeLessThanOrEqual(5)
    const card = resolveToken(theme, false, 'card')
    const grounds = [
      ...['background', 'card', 'popover', 'muted', 'accent', ...CALLOUTS].map(
        (bg) => [bg, resolveToken(theme, false, bg)] as const,
      ),
      // No link stands on a sidebar with tokens of its own.
      ...(theme.sidebar ? [] : [['sidebar', resolveToken(theme, false, 'sidebar')] as const]),
      ...TAG_COLOR_PRESETS.map(({ name }) => {
        const accent = resolveToken(theme, false, `accent-${name}`)
        return [`${name} card`, mixOklab(accent, theme.dark ? 0.09 : 0.2, card)] as const
      }),
    ]
    const unreadable = grounds.flatMap(([bg, ground]) => {
      const ratio = contrastRatio(link, ground)
      return ratio < AA_NORMAL ? [`${bg} ${ratio.toFixed(2)}`] : []
    })
    expect(unreadable).toEqual([])
  })

  it.each(
    LOOK_THEMES.filter(({ dark }) => !dark).flatMap((theme) =>
      ['date-scheduled', 'date-property'].map((fill) => ({ theme, fill, label: theme.theme })),
    ),
  )('$label — --$fill stands off the page as far as a plain chip', ({ theme, fill }) => {
    expect(tokenRatio(theme, false, fill, 'background')).toBeGreaterThanOrEqual(
      tokenRatio(theme, false, 'muted', 'background'),
    )
  })
})

describe('a sidebar with tokens of its own keeps its fields and marks readable (#7791)', () => {
  it.each(
    LOOK_THEMES.filter(({ sidebar }) => sidebar !== undefined).flatMap((theme) =>
      [
        ['foreground', 'sidebar', AA_NORMAL],
        ['muted-foreground', 'sidebar', AA_NORMAL],
        ['destructive', 'sidebar', AA_NORMAL],
        ['sync-idle', 'sidebar', NON_TEXT],
        ['sync-active', 'sidebar', NON_TEXT],
        // The space switcher and *New page*, which fill with the page's own ground.
        ['foreground', 'background', AA_NORMAL],
        ['muted-foreground', 'background', AA_NORMAL],
        ['icon', 'background', NON_TEXT],
        ['ring', 'background', NON_TEXT],
      ].map(([fg, bg, min]) => ({ theme, fg, bg, min, label: theme.theme })),
    ),
  )('$label — --$fg on --$bg', ({ theme, fg, bg, min }) => {
    const there = on('sidebar', theme, false)
    const ratio = contrastRatio(
      resolveToken(there, false, String(fg)),
      resolveToken(there, false, String(bg)),
    )
    expect(ratio).toBeGreaterThanOrEqual(Number(min))
  })
})

// Three places paint the default look's ground before the look is on the page.
describe('the ground of the default look before the app starts (#7594)', () => {
  const LOOK = {
    light: ":is(:root, .theme-light):where([data-look='spore']:not(.dark))",
    dark: ".dark:where([data-look='spore'])",
  }

  it.each(['light', 'dark'] as const)('is the look’s own, %s', (mode) => {
    const ground = readOklch(themeBlock(LOOK[mode]), 'background')
    const media = CSS_SOURCE.indexOf('@media (prefers-color-scheme: dark)')
    const bare = ':root:not([data-look]) {'
    const start = CSS_SOURCE.indexOf(bare, mode === 'dark' ? media : 0) + bare.length
    expect(readOklch(blockBody(CSS_SOURCE, start), 'background')).toEqual(ground)

    const hex = oklchToLinearSrgb(ground)
      .map(clamp01)
      .map((c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055))
      .map((c) =>
        Math.round(c * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
    const values = mode === 'dark' ? 'values-night' : 'values'
    const android = readFileSync(
      resolve(process.cwd(), `src-tauri/gen/android/app/src/main/res/${values}/look.xml`),
      'utf8',
    )
    expect(android).toContain(`<color name="page">#${hex.toUpperCase()}</color>`)
  })
})
