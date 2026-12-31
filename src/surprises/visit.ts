import type { PinPhoto } from './motion'
import { crawl } from './roach'
import { pounce, type DoupiVariant } from './pounce'
import './visit.css'

export type SurpriseKind = 'doupi' | 'doupi-line' | 'doupi-orb' | 'roach'

export async function visit(
  kind: SurpriseKind,
  signal: AbortSignal,
  pin: PinPhoto,
  skin = 'classic',
) {
  const layer = document.createElement('div')
  layer.className = 'menu-visitor'
  if (kind !== 'roach') {
    layer.setAttribute('aria-hidden', 'true')
    layer.inert = true
  }
  const forced: DoupiVariant | undefined =
    kind === 'doupi-line' ? 'line' : kind === 'doupi-orb' ? 'orb' : undefined
  const scene =
    kind === 'roach'
      ? crawl(layer)
      : await pounce(layer, signal, pin, skin, forced)
  if (!scene || signal.aborted) return
  return new Promise<boolean>((resolve) => {
    let frame: number
    let stomped = false
    const start = performance.now()
    function finish() {
      cancelAnimationFrame(frame)
      signal.removeEventListener('abort', finish)
      window.removeEventListener('resize', finish)
      layer.remove()
      resolve(stomped)
    }
    function animate(time: number) {
      if (
        document.hidden ||
        document.querySelector('dialog[open], input:focus, textarea:focus') ||
        !scene?.draw(Math.max(0, time - start))
      ) {
        finish()
        return
      }
      frame = requestAnimationFrame(animate)
    }
    signal.addEventListener('abort', finish, { once: true })
    window.addEventListener('resize', finish, { once: true })
    if (kind === 'roach') {
      scene.draw(0)
      layer.onclick = () => {
        stomped = true
        finish()
      }
    }
    document.body.append(layer)
    frame = requestAnimationFrame(animate)
  })
}
