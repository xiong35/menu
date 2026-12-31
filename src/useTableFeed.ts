import { useEffect, useRef, useState } from 'react'
import { apiBase } from './endpoints'
import { api, ApiError, type GuestData } from './shared'

export type Table = {
  revision: number
  activity: null | {
    kind:
      | 'joined'
      | 'created'
      | 'selection'
      | 'updated'
      | 'ready'
      | 'closed'
      | 'reopened'
    actor?: number
    alias?: string
    version?: number
    added?: number[]
  }
  participants: number
  activeIds: number[]
  ready: number
  counts: GuestData['counts']
  total: number
  meal: Omit<NonNullable<GuestData['meal']>, 'token'>
}

// Only snapshots update table state. Live notices are never replayed on reconnect.
export function useTableFeed(
  token: string,
  onChange: (event: Table | { roach: string; actor: number }) => void,
  onRemoved: () => void,
  onReconnect?: () => void,
) {
  const reconnect = useRef(onReconnect)
  reconnect.current = onReconnect
  const removed = useRef(onRemoved)
  removed.current = onRemoved
  const notify = useRef(onChange)
  notify.current = onChange
  const [latest, setLatest] = useState<{ token: string; table: Table }>()
  useEffect(() => {
    if (!token) return
    let gone = false
    let revision = -1
    let roster = ''
    let disconnected = false
    let stop = () => {}
    const path = 'tables/' + encodeURIComponent(token)
    function connect() {
      stop()
      if (gone || document.hidden) return
      let active = true
      let polling = false
      let stream: EventSource | undefined
      let interval = 0
      let timer = 0
      let retry = 0
      function unavailable() {
        if (!active) return
        gone = true
        stop()
        removed.current()
      }
      function receive(table: Table) {
        if (!active || table.revision < revision) return
        if (disconnected) {
          disconnected = false
          reconnect.current?.()
        }
        const next = table.activeIds?.join(',') ?? ''
        if (table.revision === revision && next === roster) return
        // A change in presence must not replay the last order toast.
        if (revision >= 0 && table.revision > revision) notify.current(table)
        roster = next
        revision = table.revision
        setLatest({ token, table })
      }
      async function poll() {
        if (polling || !active) return
        polling = true
        try {
          receive(await api<Table>(path))
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) unavailable()
          else if (active) disconnected = true
        } finally {
          polling = false
        }
      }
      function fallback() {
        if (!active || interval) return
        void poll()
        interval = window.setInterval(poll, 3000)
      }
      if (typeof EventSource === 'undefined') fallback()
      else {
        stream = new EventSource(apiBase + path + '/events', {
          withCredentials: true,
        })
        timer = window.setTimeout(fallback, 4500)
        stream.addEventListener('removed', unavailable)
        stream.addEventListener('roach', ({ data }) => {
          if (!active) return
          const { actor, alias } = JSON.parse(data)
          notify.current({ roach: alias, actor })
        })
        stream.onmessage = ({ data }) => {
          clearTimeout(timer)
          clearInterval(interval)
          interval = 0
          receive(JSON.parse(data))
        }
        stream.onerror = () => {
          fallback()
          if (stream?.readyState === EventSource.CLOSED) {
            clearTimeout(retry)
            retry = window.setTimeout(connect, 15000)
          }
        }
      }
      stop = () => {
        active = false
        stream?.close()
        clearInterval(interval)
        clearTimeout(timer)
        clearTimeout(retry)
      }
    }
    connect()
    document.addEventListener('visibilitychange', connect)
    window.addEventListener('online', connect)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', connect)
      window.removeEventListener('online', connect)
    }
  }, [token])
  return latest?.token === token ? latest.table : undefined
}
