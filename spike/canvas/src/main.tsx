import '@fontsource-variable/inter/opsz.css'
import './spike.css'
import { createRoot } from 'react-dom/client'

import { installBench, startClock } from './bench'
import { makeScene } from './scene'

const params = new URLSearchParams(location.search)
const engine = params.get('engine') === 'rf' ? 'rf' : 'custom'
const n = Number(params.get('n') ?? 300)
const cull = params.get('cull') !== '0'
const minimap = params.get('minimap') !== '0'
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

const scene = makeScene(n)
installBench(scene, {
  engine,
  n,
  cull,
  minimap,
  edges: scene.edges.length,
  groups: scene.groups.length,
})

const { Canvas } =
  engine === 'rf' ? await import('./rf/RfCanvas') : await import('./custom/CustomCanvas')

function Hud() {
  const link = (e: string) => {
    const p = new URLSearchParams(params)
    p.set('engine', e)
    return `?${p.toString()}`
  }
  return (
    <div className="hud">
      <a href={link('rf')} aria-current={engine === 'rf'}>
        React Flow
      </a>
      <a href={link('custom')} aria-current={engine === 'custom'}>
        Custom
      </a>
      <span>
        {n} cards · {scene.edges.length} edges
      </span>
    </div>
  )
}

startClock()
createRoot(document.getElementById('root') as HTMLElement).render(
  <>
    <Canvas scene={scene} cull={cull} minimap={minimap} />
    {params.get('hud') !== '0' && <Hud />}
  </>,
)
