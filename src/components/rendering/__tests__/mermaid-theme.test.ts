/**
 * Tests for the token-driven Mermaid theme.
 *
 * happy-dom has no 2D canvas, so a fake context stands in: it paints a `#rrggbb`
 * fill as that colour and anything else it cannot parse as nothing, the way a
 * real engine ignores an unparseable `fillStyle`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  mermaidThemeCss,
  mermaidThemeVariables,
  readDiagramColors,
} from '@/components/rendering/mermaid-theme'

const TOKENS = {
  '--background': '#fafafa',
  '--muted': '#eeeeee',
  '--foreground': '#111111',
  '--muted-foreground': '#666666',
  '--border': '#e0e0e0',
  '--status-pending': '#fff8d0',
  '--status-pending-foreground': '#806000',
  '--status-active': '#e0ecff',
  '--status-active-foreground': '#203070',
  '--status-done': '#e0f8e8',
  '--status-done-foreground': '#205030',
  '--alert-error': '#ffe8e8',
  '--alert-error-foreground': '#902020',
  '--accent-blue': '#0000c0',
  '--accent-orange': '#c08000',
  '--accent-emerald': '#00c080',
  '--accent-violet': '#8000c0',
  '--accent-amber': '#c0c000',
  '--accent-rose': '#c00040',
  '--accent-slate': '#608080',
}

function fakeContext(): CanvasRenderingContext2D {
  let fill = 'transparent'
  const pixels = new Uint8ClampedArray(4 * 32)
  return {
    get fillStyle() {
      return fill
    },
    set fillStyle(value: string) {
      if (value === 'transparent' || /^#[0-9a-f]{6}$/.test(value)) fill = value
    },
    fillRect(x: number) {
      if (fill === 'transparent') return
      for (let i = 0; i < 3; i++)
        pixels[x * 4 + i] = Number.parseInt(fill.slice(1 + i * 2, 3 + i * 2), 16)
      pixels[x * 4 + 3] = 255
    },
    getImageData: () => ({ data: pixels }),
  } as unknown as CanvasRenderingContext2D
}

function setTokens(tokens: Record<string, string>): void {
  for (const [name, value] of Object.entries(tokens)) {
    document.documentElement.style.setProperty(name, value)
  }
}

describe('readDiagramColors', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.documentElement.removeAttribute('style')
  })

  it('resolves every diagram token to #rrggbb', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      fakeContext as unknown as HTMLCanvasElement['getContext'],
    )
    setTokens(TOKENS)
    expect(readDiagramColors()).toEqual({
      background: '#fafafa',
      fill: '#eeeeee',
      text: '#111111',
      line: '#666666',
      grid: '#e0e0e0',
      note: '#fff8d0',
      noteLine: '#806000',
      active: '#e0ecff',
      activeLine: '#203070',
      done: '#e0f8e8',
      doneLine: '#205030',
      crit: '#ffe8e8',
      critLine: '#902020',
      blue: '#0000c0',
      orange: '#c08000',
      emerald: '#00c080',
      violet: '#8000c0',
      amber: '#c0c000',
      rose: '#c00040',
      slate: '#608080',
    })
  })

  it('returns null when a token cannot be painted, never the previous token’s colour', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      fakeContext as unknown as HTMLCanvasElement['getContext'],
    )
    setTokens({ ...TOKENS, '--foreground': 'not-a-colour' })
    expect(readDiagramColors()).toBeNull()
  })

  it('returns null without a 2D canvas', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    expect(readDiagramColors()).toBeNull()
  })
})

/** The accents a series of slices, branches or branches of a mind map cycles through. */
const SERIES = {
  blue: '#0000c8',
  orange: '#c86400',
  emerald: '#00c864',
  violet: '#6400c8',
  amber: '#c8c800',
  rose: '#c80064',
  slate: '#646464',
}

describe('mermaidThemeVariables', () => {
  const colors = {
    background: '#000001',
    fill: '#000002',
    text: '#000003',
    line: '#000004',
    grid: '#000005',
    note: '#000006',
    noteLine: '#000007',
    active: '#000008',
    activeLine: '#000009',
    done: '#00000a',
    doneLine: '#00000b',
    crit: '#00000c',
    critLine: '#00000d',
    ...SERIES,
  }

  it('paints text in the text token on the fill token, and strokes and edges in the line token', () => {
    const v = mermaidThemeVariables(colors, true, 'Inter')
    expect(v).toMatchObject({
      darkMode: true,
      fontFamily: 'Inter',
      primaryColor: '#000002',
      primaryTextColor: '#000003',
      primaryBorderColor: '#000004',
      lineColor: '#000004',
    })
  })

  it('leaves edge labels and clusters on the canvas, so neither paints a box', () => {
    const v = mermaidThemeVariables(colors, false, 'Inter')
    // Mermaid derives `clusterBkg` from `tertiaryColor`.
    expect(v).toMatchObject({ edgeLabelBackground: '#000001', tertiaryColor: '#000001' })
  })

  it('gives every filled shape a border of its own stroke token', () => {
    expect(mermaidThemeVariables(colors, false, 'Inter')).toMatchObject({
      primaryBorderColor: '#000004',
      noteBkgColor: '#000006',
      noteBorderColor: '#000007',
      taskBkgColor: '#000002',
      taskBorderColor: '#000004',
      activeTaskBkgColor: '#000008',
      activeTaskBorderColor: '#000009',
      doneTaskBkgColor: '#00000a',
      doneTaskBorderColor: '#00000b',
      critBkgColor: '#00000c',
      critBorderColor: '#00000d',
    })
  })

  it('keeps gantt section bands and ER rows on the canvas and fill tokens, never white', () => {
    expect(mermaidThemeVariables(colors, true, 'Inter')).toMatchObject({
      sectionBkgColor: '#000002',
      altSectionBkgColor: '#000001',
      rowOdd: '#000001',
      rowEven: '#000002',
      taskTextColor: '#000003',
      taskTextLightColor: '#000003',
    })
  })
})

describe('a series of slices, branches or sections', () => {
  const colors = {
    background: '#ffffff',
    fill: '#eeeeee',
    text: '#111111',
    line: '#666666',
    grid: '#e0e0e0',
    note: '#fff8d0',
    noteLine: '#806000',
    active: '#e0ecff',
    activeLine: '#203070',
    done: '#e0f8e8',
    doneLine: '#205030',
    crit: '#ffe8e8',
    critLine: '#902020',
    ...SERIES,
  }
  const keys = (prefix: string, from: number, count: number) =>
    Array.from({ length: count }, (_, i) => `${prefix}${from + i}`)

  it.each([
    ['pie slices', keys('pie', 1, 12)],
    ['mind map and timeline sections', keys('cScale', 0, 12)],
    ['git branches', keys('git', 0, 8)],
  ])('gives %s a colour each, none of them the page or the node fill', (_name, names) => {
    const v = mermaidThemeVariables(colors, false, 'Inter')
    const used = names.map((name) => v[name])
    expect(new Set([...used, colors.background, colors.fill]).size).toBe(names.length + 2)
    for (const color of used) expect(color).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('tints a filled shape with its accent and outlines a slice in the line token', () => {
    expect(mermaidThemeVariables(colors, true, 'Inter')).toMatchObject({
      pie1: '#b3b3ef', // 30% of #0000c8 on #ffffff
      cScale0: '#b3b3ef',
      pie8: '#d9d9f7', // the second round: 15%
      pieOpacity: '1',
      pieStrokeColor: '#666666',
      pieOuterStrokeColor: '#666666',
      cScaleInv0: '#666666',
      cScaleInv11: '#666666',
    })
  })

  it('draws a branch in its accent, darkened in a light theme, under a label that reads on it', () => {
    expect(mermaidThemeVariables(colors, true, 'Inter')).toMatchObject({
      git0: '#0000c8',
      git1: '#c86400',
      git7: '#666666',
      branchLabelColor: '#000000',
    })
    expect(mermaidThemeVariables(colors, false, 'Inter')).toMatchObject({
      git0: '#000078', // 60% of #0000c8 on black
      git1: '#783c00',
      git7: '#666666',
      branchLabelColor: '#ffffff',
    })
  })
})

describe('mermaidThemeCss', () => {
  const colors = {
    background: '#000001',
    fill: '#000002',
    text: '#000003',
    line: '#000004',
    grid: '#000005',
    note: '#000006',
    noteLine: '#000007',
    active: '#000008',
    activeLine: '#000009',
    done: '#00000a',
    doneLine: '#00000b',
    crit: '#00000c',
    critLine: '#00000d',
    ...SERIES,
  }
  const css = mermaidThemeCss(colors, true)

  it('puts class-diagram edge labels on the canvas, not the node fill', () => {
    expect(css).toContain('.labelBkg, .edgeLabel .label span { background-color: #000001; }')
    expect(css).toContain('.edgeLabel .label rect { fill: #000001; }')
  })

  it('draws a mind map’s edges in the branch strokes, not the faint section tints', () => {
    expect(css).toContain('.section-edge--1 { stroke: #0000c8; }')
    expect(css).toContain('.section-edge-0 { stroke: #c86400; }')
    expect(css).toContain('.section-edge-10 { stroke: #6400c8; }')
    expect(mermaidThemeCss(colors, false)).toContain('.section-edge-0 { stroke: #783c00; }')
  })

  it('outlines a pie legend’s swatches as the slices are', () => {
    expect(css).toContain('.legend rect { stroke: #000004 !important; }')
  })

  it('fills ER zero markers with the canvas, not white', () => {
    expect(css).toContain('.marker.er circle { fill: #000001; }')
  })
})
