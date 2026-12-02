// A deterministic scene both engines render: cards in clusters of twelve, each
// cluster inside a group, edges within and across clusters. Same seed, same scene.

export type CardColor = 'none' | 'red' | 'orange' | 'green' | 'blue' | 'purple'

export interface CardData {
  title: string
  body: string
  tags: string[]
  todo: 'TODO' | 'DONE' | null
  link: string | null
  color: CardColor
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface SceneCard extends Rect {
  id: string
  group: string | null
  data: CardData
}

export interface SceneGroup extends Rect {
  id: string
  label: string
}

export interface SceneEdge {
  id: string
  source: string
  target: string
  label: string | null
}

export interface Scene {
  cards: SceneCard[]
  groups: SceneGroup[]
  edges: SceneEdge[]
  bounds: Rect
}

export const CARD_W = 240
const COLS = 4
const PER_CLUSTER = 12
const GAP = 40
const PAD = 32
const HEADER = 36
const CLUSTER_GAP = 160

const WORDS = (
  'agaric spore mycelium outline block journal agenda tag page link query ' +
  'garden research draft review sync device history archive meeting idea ' +
  'project roadmap reading summary quote source task deadline sketch theory ' +
  'pattern cluster signal memory question answer evidence claim note'
).split(' ')
const COLORS: CardColor[] = ['none', 'none', 'none', 'red', 'orange', 'green', 'blue', 'purple']

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function makeScene(n: number, seed = 42): Scene {
  const rnd = mulberry32(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T
  const words = (k: number) => Array.from({ length: k }, () => pick(WORDS)).join(' ')
  const sentence = () => {
    const s = words(8 + Math.floor(rnd() * 10))
    return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`
  }

  const clusters = Math.ceil(n / PER_CLUSTER)
  const clusterCols = Math.ceil(Math.sqrt(clusters))
  const rowH = 190
  const clusterW = PAD * 2 + COLS * CARD_W + (COLS - 1) * GAP
  const clusterH = HEADER + PAD * 2 + 3 * rowH - GAP

  const cards: SceneCard[] = []
  const groups: SceneGroup[] = []
  for (let c = 0; c < clusters; c++) {
    const gx = (c % clusterCols) * (clusterW + CLUSTER_GAP)
    const gy = Math.floor(c / clusterCols) * (clusterH + CLUSTER_GAP)
    const gid = `g${c}`
    groups.push({ id: gid, x: gx, y: gy, w: clusterW, h: clusterH, label: words(2) })
    for (let i = 0; i < PER_CLUSTER && cards.length < n; i++) {
      const col = i % COLS
      const row = Math.floor(i / COLS)
      const sentences = 1 + Math.floor(rnd() * 2)
      cards.push({
        id: `c${cards.length}`,
        x: gx + PAD + col * (CARD_W + GAP),
        y: gy + HEADER + PAD + row * rowH,
        w: CARD_W,
        h: 110 + Math.floor(rnd() * 3) * 20,
        group: gid,
        data: {
          title: words(2 + Math.floor(rnd() * 3)).replace(/^./, (m) => m.toUpperCase()),
          body: Array.from({ length: sentences }, sentence).join(' '),
          tags: [...new Set(Array.from({ length: Math.floor(rnd() * 3) }, () => pick(WORDS)))],
          todo: rnd() < 0.2 ? (rnd() < 0.5 ? 'TODO' : 'DONE') : null,
          link: rnd() < 0.3 ? words(2) : null,
          color: pick(COLORS),
        },
      })
    }
  }

  const edges: SceneEdge[] = []
  const edge = (a: SceneCard, b: SceneCard) =>
    edges.push({
      id: `e${edges.length}`,
      source: a.id,
      target: b.id,
      label: rnd() < 0.15 ? pick(['supports', 'contradicts', 'see also', 'next', 'source']) : null,
    })
  for (let i = 0; i < cards.length; i++) {
    const a = cards[i] as SceneCard
    const local = i % PER_CLUSTER
    if (local % COLS !== COLS - 1 && i + 1 < cards.length && rnd() < 0.7)
      edge(a, cards[i + 1] as SceneCard)
    if (local + COLS < PER_CLUSTER && i + COLS < cards.length && rnd() < 0.3)
      edge(a, cards[i + COLS] as SceneCard)
    if (rnd() < 0.15) {
      const other = cards[
        Math.min(cards.length - 1, i + PER_CLUSTER + Math.floor(rnd() * PER_CLUSTER))
      ] as SceneCard
      if (other.group !== a.group) edge(a, other)
    }
  }

  const right = Math.max(...groups.map((g) => g.x + g.w))
  const bottom = Math.max(...groups.map((g) => g.y + g.h))
  return { cards, groups, edges, bounds: { x: 0, y: 0, w: right, h: bottom } }
}
