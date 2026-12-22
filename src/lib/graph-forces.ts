/**
 * Shared d3-force tuning for the graph layout.
 *
 * The worker (`src/workers/graph-worker.ts`) and the main-thread fallback
 * (`src/lib/graph-sim-helpers.ts`) run the SAME d3-force simulation — one off
 * the main thread, one on it when the worker is unavailable. Their force
 * configuration (link distance, charge, centering, collision, gravity) must
 * stay byte-identical so the two code paths produce the same layout. This
 * module is the single source of truth for that configuration.
 *
 * DOM-free by construction: it imports only from `d3-force` so both the worker
 * scope and the main thread can share it.
 */

import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force'

// ── Tuning constants ─────────────────────────────────────────────────

/** Target length of each link (`forceLink.distance`). */
export const LINK_DISTANCE = 60

/**
 * Repulsion is `-(CHARGE_BASE + CHARGE_PER_SQRT_DEGREE·√degree)`, so a hub
 * clears room for its neighbours while an unlinked page stays close.
 */
const CHARGE_BASE = 60
const CHARGE_PER_SQRT_DEGREE = 40

/** Beyond this distance nodes stop repelling, so gravity keeps separate clusters together. */
const CHARGE_DISTANCE_MAX = 180

/** Space kept clear around each node's disc (`forceCollide`). */
const COLLIDE_PADDING = 10

const NODE_RADIUS_MIN = 3
const NODE_RADIUS_MAX = 12
const NODE_RADIUS_PER_SQRT_DEGREE = 1.5

/**
 * Strength of the x/y forces pulling nodes toward the centre
 * (`forceX/forceY.strength`) on a square canvas; see `gravityForces`.
 */
export const GRAVITY_STRENGTH = 0.05

/**
 * Alpha to nudge the simulation with after a resize (or an in-place topology
 * swap, or a kept layout coming back) so the existing layout DRIFTS to the new
 * centre instead of restarting cold. Callers apply it
 * (`sim.alpha(RESIZE_ALPHA).restart()`) — the force helpers below only
 * reconfigure forces, never touch alpha.
 */
export const RESIZE_ALPHA = 0.3

/**
 * Ticks a reduced-motion layout runs synchronously before it is shown once,
 * on both paths, so the user never watches it settle. d3's default
 * `alphaDecay` brings a full-strength start down to `alphaMin` in this many
 * ticks, the same run an animated layout takes.
 */
export const REDUCED_MOTION_TICK_LIMIT = 300

/**
 * Alpha a fresh simulation starts at. Nodes that arrive with positions are a
 * kept layout coming back: one that had stopped, with nothing new in
 * it (`keptSettled`), starts at rest; otherwise it starts warm, so it appears
 * settled and only new nodes drift in. With no positions, d3's full-strength
 * start lays it out.
 */
export function startAlpha(nodes: readonly SimulationNodeDatum[], keptSettled: boolean): number {
  if (keptSettled) return 0
  return nodes.some((n) => n.x !== undefined) ? RESIZE_ALPHA : 1
}

/**
 * Ticks a cold animated layout runs before its first frame: enough that the
 * graph has near its final extent and can be fitted to the view at once, where
 * the rest of the run lasts seconds.
 */
export const WARM_UP_TICKS = 60

/**
 * Node moves the warm-up may spend. A tick costs about as much as the graph is
 * large, and nothing is drawn until the last one, so a large graph gets fewer.
 */
const WARM_UP_NODE_TICKS = 30_000

/** Run a layout that starts from nothing past its first, shapeless ticks. */
export function warmUp(sim: {
  alpha: () => number
  nodes: () => readonly unknown[]
  tick: (iterations: number) => unknown
}): void {
  if (sim.alpha() !== 1) return
  sim.tick(Math.min(WARM_UP_TICKS, Math.ceil(WARM_UP_NODE_TICKS / sim.nodes().length)))
}

// ── Types ────────────────────────────────────────────────────────────

/** Minimum node shape the link force's `.id` accessor needs. */
export interface ForceNode extends SimulationNodeDatum {
  id: string
  /** Links on screen, in and out. */
  degree?: number
}

export interface GraphForceDimensions {
  width: number
  height: number
}

// ── Force builders ───────────────────────────────────────────────────

/**
 * Node radius from its link count: area tracks degree, so `r` grows with
 * √degree, from 3 for an unlinked page up to 12.
 */
export function nodeRadius(degree: number): number {
  return Math.min(
    NODE_RADIUS_MIN + NODE_RADIUS_PER_SQRT_DEGREE * Math.sqrt(degree),
    NODE_RADIUS_MAX,
  )
}

/**
 * The x/y pull toward the centre. Along the canvas's shorter side it is
 * stronger by the square of the aspect ratio, so a phone's tall canvas gets a
 * tall layout instead of a round one with empty bands above and below.
 * Capped at 1, d3's upper bound: past it each tick overshoots the centre, and
 * on a long thin canvas the layout is flung off to infinity.
 */
function gravityForces<N extends ForceNode>({ width, height }: GraphForceDimensions) {
  const aspect = width / height
  const pull = (stretch: number) => Math.min(GRAVITY_STRENGTH * Math.max(1, stretch) ** 2, 1)
  return {
    x: forceX<N>(width / 2).strength(pull(1 / aspect)),
    y: forceY<N>(height / 2).strength(pull(aspect)),
  }
}

/**
 * Configure the full set of layout forces on `sim` (link, charge, centre,
 * collide, x/y gravity) using the shared tuning constants. Charge and
 * collision read each node's `degree`, so both paths must carry it.
 * Returns `sim` so it can be chained onto a fresh `forceSimulation(...)`.
 *
 * `edges` is bound to the link force with an id accessor, so string
 * `source`/`target` ids resolve against the simulation's current node array.
 */
export function applyGraphForces<N extends ForceNode, E extends SimulationLinkDatum<N>>(
  sim: Simulation<N, E>,
  options: { edges: E[] } & GraphForceDimensions,
): Simulation<N, E> {
  const { edges, width, height } = options
  const gravity = gravityForces<N>(options)
  return sim
    .force(
      'link',
      forceLink<N, E>(edges)
        .id((d) => d.id)
        .distance(LINK_DISTANCE),
    )
    .force(
      'charge',
      forceManyBody<N>()
        .strength((d) => -(CHARGE_BASE + CHARGE_PER_SQRT_DEGREE * Math.sqrt(d.degree ?? 0)))
        .distanceMax(CHARGE_DISTANCE_MAX),
    )
    .force('center', forceCenter<N>(width / 2, height / 2))
    .force(
      'collide',
      forceCollide<N>((d) => nodeRadius(d.degree ?? 0) + COLLIDE_PADDING),
    )
    .force('x', gravity.x)
    .force('y', gravity.y)
}

/**
 * Re-anchor the centring/bounds forces (centre + x/y gravity) to new canvas
 * dimensions IN PLACE, without re-seeding node positions. Mirrors the worker's
 * `resize` handler and the main-thread `applyResizeForces` path. Does NOT touch
 * alpha — the caller nudges with {@link RESIZE_ALPHA} as appropriate for its
 * (animated vs. reduced-motion) path.
 */
export function applyResizeForces<N extends ForceNode, E extends SimulationLinkDatum<N>>(
  sim: Simulation<N, E>,
  dimensions: GraphForceDimensions,
): void {
  const { width, height } = dimensions
  const gravity = gravityForces<N>(dimensions)
  sim.force('center', forceCenter<N>(width / 2, height / 2))
  sim.force('x', gravity.x)
  sim.force('y', gravity.y)
}
