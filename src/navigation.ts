import { useLayoutEffect, useRef } from 'react'

// Only page identifiers go into browser history, never orders or edit credentials.
type Layer = () => boolean
const layers: Layer[] = []
let accountForLayers = () => {}

export function useBackLayer(enabled: boolean, dismiss: Layer) {
  const latest = useRef(dismiss)
  latest.current = dismiss
  useLayoutEffect(() => {
    if (!enabled) return
    const close = () => latest.current()
    layers.push(close)
    queueMicrotask(accountForLayers)
    return () => {
      layers.splice(layers.indexOf(close), 1)
      queueMicrotask(accountForLayers)
    }
  }, [enabled])
}

export function usePageHistory<T>(page: T, restore: (page: T) => void, ready = true) {
  const latest = useRef(restore)
  latest.current = restore
  const key = JSON.stringify(page)
  const active = useRef(key)
  const initializing = useRef(false)
  useLayoutEffect(() => {
    if (!ready) return
    active.current = key
    const original = history.scrollRestoration
    history.scrollRestoration = 'manual'
    const entry = (depth: number) => ({ page: active.current, depth, y: window.scrollY })
    // Reload restores tabs and table selection, but never reopens a draft dialog.
    const previous = history.state
    if (previous?.page && previous.page !== key) {
      initializing.current = true
      active.current = previous.page
      latest.current(JSON.parse(previous.page))
      requestAnimationFrame(() => window.scrollTo(0, previous.y))
    }
    history.replaceState(entry(0), '')
    let lastWrite = 0
    function remember() {
      // Mobile browsers rate-limit History API calls during a long scroll.
      if (performance.now() - lastWrite < 400) return
      lastWrite = performance.now()
      if (history.state?.page === active.current)
        history.replaceState({ ...history.state, y: window.scrollY }, '')
    }
    function sync() {
      path = location.pathname
      const depth = history.state?.depth ?? 0
      if (depth > layers.length) history.go(layers.length - depth)
      for (let i = depth; i < layers.length; i++) history.pushState(entry(i + 1), '')
    }
    accountForLayers = sync
    let path = location.pathname
    function back(event: PopStateEvent) {
      // Going back across an invitation boundary must load the matching table.
      if (location.pathname !== path) {
        location.reload()
        return
      }
      const next = event.state
      if (!next?.page) return
      const depth = next.page === active.current ? next.depth : 0
      for (let i = layers.length - 1; i >= depth; i--) {
        if (!layers[i]()) {
          history.pushState(entry(i + 1), '')
          return
        }
      }
      if (next.page !== active.current) {
        active.current = next.page
        latest.current(JSON.parse(next.page))
      }
      if (depth > layers.length) history.replaceState(entry(layers.length), '')
      requestAnimationFrame(() => window.scrollTo(0, next.y))
    }
    function snapshot() {
      lastWrite = -Infinity
      remember()
    }
    window.addEventListener('scrollend', snapshot)
    window.addEventListener('popstate', back)
    window.addEventListener('scroll', remember)
    return () => {
      window.removeEventListener('scrollend', snapshot)
      window.removeEventListener('popstate', back)
      window.removeEventListener('scroll', remember)
      history.scrollRestoration = original
      accountForLayers = () => {}
    }
  }, [ready])
  useLayoutEffect(() => {
    if (initializing.current) { initializing.current = false; return }
    if (!ready || active.current === key) return
    active.current = key
    const state = { page: key, depth: 0, y: 0 }
    if (history.state?.depth) history.replaceState(state, '')
    else history.pushState(state, '')
    window.scrollTo(0, 0)
  }, [key, ready])
}
