import { useEffect, useRef, useState } from 'react'
import type { SurpriseKind } from './visit'

const preview = new URLSearchParams(location.search).get('egg')
const demo: SurpriseKind | null =
  preview === 'doupi' ||
  preview === 'doupi-line' ||
  preview === 'doupi-orb' ||
  preview === 'roach'
    ? preview
    : null

export function useMenuSurprises(
  enabled: boolean,
  skin: string,
  onStomp: () => void,
) {
  const stomp = useRef(onStomp)
  stomp.current = onStomp
  // The photos belong to the page, not to the short-lived visitor animation.
  const [tossed, setTossed] = useState<ReadonlySet<string>>(() => new Set())
  const [pins] = useState(() => {
    const el = document.createElement('div')
    el.className = 'pinned-dishes'
    el.inert = true
    el.setAttribute('aria-hidden', 'true')
    return el
  })
  // Pausing the visitor (e.g. opening a dish) must not restart photo timers.
  const [restoreTimers] = useState(() => new Set<number>())
  useEffect(() => {
    return () => {
      if (!restoreTimers.size) return
      restoreTimers.forEach((timer) => clearTimeout(timer))
      restoreTimers.clear()
      pins.replaceChildren()
      setTossed(new Set())
    }
  }, [skin, pins, restoreTimers])

  useEffect(() => {
    if (!enabled) return
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let timer: number
    let run: AbortController | undefined

    function stop() {
      clearTimeout(timer)
      run?.abort()
      pins.remove()
    }

    function schedule(first = false) {
      if (document.hidden || motion.matches) return
      const seconds = demo
        ? first
          ? 1
          : 3
        : first
          ? 5 + Math.random() * 5
          : 20 + Math.random() * 10
      timer = window.setTimeout(play, seconds * 1000)
    }

    async function play() {
      const chance = Math.random()
      const kind: SurpriseKind | null =
        demo ?? (chance < 0.1 ? 'doupi' : chance < 0.35 ? 'roach' : null)
      if (
        !kind ||
        document.querySelector('dialog[open], input:focus, textarea:focus')
      ) {
        schedule()
        return
      }
      const controller = new AbortController()
      run = controller
      try {
        const { visit } = await import('./visit')
        if (!controller.signal.aborted) {
          const stomped = await visit(
            kind,
            controller.signal,
            (key, dish) => {
              if (!pins.isConnected) document.body.append(pins)
              pins.append(dish)
              setTossed((previous) => new Set(previous).add(key))
              const timer = window.setTimeout(() => {
                restoreTimers.delete(timer)
                dish.remove()
                if (!pins.childElementCount) pins.remove()
                setTossed((previous) => {
                  const next = new Set(previous)
                  next.delete(key)
                  return next
                })
              }, 20_000)
              restoreTimers.add(timer)
            },
            skin,
          )
          if (stomped) stomp.current()
        }
      } catch {
        // A missing optional asset must not interrupt ordering.
      } finally {
        if (!controller.signal.aborted) schedule()
      }
    }

    function restart() {
      stop()
      if (pins.childElementCount && !document.hidden && !motion.matches)
        document.body.append(pins)
      schedule(true)
    }
    restart()
    document.addEventListener('visibilitychange', restart)
    motion.addEventListener('change', restart)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', restart)
      motion.removeEventListener('change', restart)
    }
  }, [enabled, skin, pins, restoreTimers])
  return tossed
}
