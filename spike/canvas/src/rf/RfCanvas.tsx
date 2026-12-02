import '@xyflow/react/dist/style.css'
import './rf.css'
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  ConnectionMode,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  addEdge,
  useEdgesState,
  useInternalNode,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  useStore,
  type Connection,
  type Edge,
  type FinalConnectionState,
  type EdgeProps,
  type InternalNode,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import { memo, useCallback, useEffect, useState, type ReactNode } from 'react'

import { homeViewport, markReady, registerEngine } from '../bench'
import { CardBody } from '../Card'
import { FAR_ZOOM, pickSides, sidePoint, type Side } from '../geometry'
import type { CardData, Rect, Scene } from '../scene'

type CardNode = Node<{ card: CardData }, 'card'>
type GroupNode = Node<{ label: string }, 'groupBox'>
// One Node over a data union, not a union of Nodes: CI installs only the root
// package, so `@xyflow/react` types are unresolved there and a union of them
// trips no-redundant-type-constituents.
type AnyNode = Node<{ card: CardData } | { label: string }>

const POS: Record<Side, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
}
const SIDES = Object.values(POS)

const CardNodeView = memo(({ data, selected }: NodeProps<CardNode>) => (
  <>
    <NodeResizer isVisible={selected} minWidth={160} minHeight={80} />
    {SIDES.map((p) => (
      <Handle key={p} id={p} type="source" position={p} className="rf-handle" />
    ))}
    <div
      className={selected ? 'card-frame is-selected' : 'card-frame'}
      data-color={data.card.color}
    >
      <CardBody data={data.card} />
    </div>
  </>
))

const GroupNodeView = memo(({ data, selected }: NodeProps<GroupNode>) => (
  <>
    <NodeResizer isVisible={selected} minWidth={240} minHeight={160} />
    <div className={selected ? 'group-frame is-selected' : 'group-frame'}>
      <div className="group-label">{data.label}</div>
    </div>
  </>
))

function rectOf(n: InternalNode): Rect {
  const { x, y } = n.internals.positionAbsolute
  return { x, y, w: n.measured.width ?? 0, h: n.measured.height ?? 0 }
}

const FloatingEdge = memo(({ id, source, target, markerEnd, label }: EdgeProps) => {
  const s = useInternalNode(source)
  const t = useInternalNode(target)
  if (!s || !t) return null
  const a = rectOf(s)
  const b = rectOf(t)
  const [sa, sb] = pickSides(a, b)
  const [sx, sy] = sidePoint(a, sa)
  const [tx, ty] = sidePoint(b, sb)
  const [path, lx, ly] = getBezierPath({
    sourceX: sx,
    sourceY: sy,
    sourcePosition: POS[sa],
    targetX: tx,
    targetY: ty,
    targetPosition: POS[sb],
  })
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div
            className="edge-label nodrag nopan"
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`,
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
})

const nodeTypes = { card: CardNodeView, groupBox: GroupNodeView }
const edgeTypes = { floating: FloatingEdge }
const marker = {
  type: MarkerType.ArrowClosed,
  color: 'var(--muted-foreground)',
  width: 18,
  height: 18,
}
const defaultEdgeOptions = { type: 'floating', markerEnd: marker }

function toNodes(scene: Scene): AnyNode[] {
  const groups = new Map(scene.groups.map((g) => [g.id, g]))
  const out: AnyNode[] = scene.groups.map((g) => ({
    id: g.id,
    type: 'groupBox',
    position: { x: g.x, y: g.y },
    width: g.w,
    height: g.h,
    data: { label: g.label },
  }))
  for (const c of scene.cards) {
    const g = c.group ? groups.get(c.group) : undefined
    out.push({
      id: c.id,
      type: 'card',
      position: g ? { x: c.x - g.x, y: c.y - g.y } : { x: c.x, y: c.y },
      ...(g ? { parentId: g.id } : {}),
      width: c.w,
      height: c.h,
      data: { card: c.data },
    })
  }
  return out
}

function toEdges(scene: Scene): Edge[] {
  return scene.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    type: 'floating',
    markerEnd: marker,
    ...(e.label ? { label: e.label } : {}),
  }))
}

function ZoomLevelRoot({ children }: { children: ReactNode }) {
  const far = useStore((s) => s.transform[2] < FAR_ZOOM)
  return (
    <div className="rf-root" data-zoom={far ? 'far' : 'near'}>
      {children}
    </div>
  )
}

function BenchBridge({ setNodes }: { setNodes: ReturnType<typeof useNodesState<AnyNode>>[1] }) {
  const rf = useReactFlow()
  const initialized = useNodesInitialized()
  useEffect(() => {
    registerEngine({
      setViewport: (v) => void rf.setViewport({ x: v.x, y: v.y, zoom: v.k }),
      selectIds: (ids) => {
        const want = new Set(ids)
        setNodes((ns) =>
          ns.map((n) => (n.selected === want.has(n.id) ? n : { ...n, selected: want.has(n.id) })),
        )
      },
      cardElement: (id) =>
        document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`),
    })
  }, [rf, setNodes])
  useEffect(() => {
    if (initialized) markReady()
  }, [initialized])
  return null
}

function Flow({ scene, cull, minimap }: CanvasProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<AnyNode>(toNodes(scene))
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toEdges(scene))
  const [home] = useState(() => homeViewport(scene))
  const onConnect = useCallback(
    (c: Connection) => setEdges((eds) => addEdge({ ...c, ...defaultEdgeOptions }, eds)),
    [setEdges],
  )
  // Obsidian connects when the drag ends anywhere on the target card, not only on a handle.
  const onConnectEnd = useCallback(
    (e: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || !state.fromNode) return
      const p = 'changedTouches' in e ? e.changedTouches[0] : e
      if (!p) return
      const hit = document
        .elementFromPoint(p.clientX, p.clientY)
        ?.closest<HTMLElement>('.react-flow__node-card')
      const target = hit?.dataset.id
      if (!target || target === state.fromNode.id) return
      onConnect({ source: state.fromNode.id, target, sourceHandle: null, targetHandle: null })
    },
    [onConnect],
  )
  const dark = document.documentElement.classList.contains('dark')
  return (
    <ZoomLevelRoot>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultEdgeOptions={defaultEdgeOptions}
        connectionMode={ConnectionMode.Loose}
        defaultViewport={{ x: home.x, y: home.y, zoom: home.k }}
        minZoom={0.03}
        maxZoom={2}
        snapToGrid
        snapGrid={[10, 10]}
        onlyRenderVisibleElements={cull}
        panOnScroll
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panOnDrag={[1, 2]}
        deleteKeyCode={['Backspace', 'Delete']}
        multiSelectionKeyCode="Shift"
        proOptions={{ hideAttribution: true }}
        colorMode={dark ? 'dark' : 'light'}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
        {minimap && <MiniMap pannable zoomable />}
        <Controls showInteractive={false} />
        <BenchBridge setNodes={setNodes} />
      </ReactFlow>
    </ZoomLevelRoot>
  )
}

interface CanvasProps {
  scene: Scene
  cull: boolean
  minimap: boolean
}

export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Flow {...props} />
    </ReactFlowProvider>
  )
}
