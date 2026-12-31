import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, type Dish } from './shared'
import {
  guestAlias,
  savedGuestAlias,
  rememberGuestAlias,
  proof,
  type Pick,
} from './guestOrders'
import { loadAliasPrefixes } from './aliasPrefixes'
import { useTableFeed } from './useTableFeed'
import type { Announce } from './Toasts'

type Choices = { alias: string; note: string; items: Pick[]; ready: boolean }
type Mine = Choices & {
  id: number
  order: number | null
  version: number
  mutation: string | null
}
type Pending = Choices & {
  version: number
  mutation: string
  previous?: string
}
const key = (token: string) => 'bear-member:' + token
function rememberEditor(token: string, editor: string) {
  localStorage.setItem(key(token), editor)
}
export function homeEditor(cartProof: string) {
  const saved = localStorage.getItem('bear-opening')
  if (saved?.startsWith(cartProof + ':')) return saved.slice(65)
  const editor = proof()
  localStorage.setItem('bear-opening', cartProof + ':' + editor)
  return editor
}

export function useCollaboration(
  token: string,
  dishes: Dish[] | undefined,
  active: boolean,
  muted: boolean,
  announce: Announce,
) {
  const path = 'tables/' + encodeURIComponent(token)
  const draftKey = key(token) + ':draft'
  const [mine, setMine] = useState<Mine>()
  const [removed, setRemoved] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [slow, setSlow] = useState(false)
  const editor = useRef('')
  const latest = useRef<Mine | undefined>(undefined)
  const draft = useRef<Pending | undefined>(undefined)
  const sending = useRef(false)
  const timer = useRef(0)
  const retry = useRef(0)
  const cooling = useRef(false)
  const joining = useRef(false)
  const lastSeen = useRef(0)
  const leaving = useRef(false)
  // A late join, edit or heartbeat must not put us back in the roster.
  const inFlight = useRef(new Set<Promise<unknown>>())
  async function atTable<T>(action: string, body: unknown) {
    const request = api<T>(path + action, body)
    inFlight.current.add(request)
    try {
      return await request
    } finally {
      inFlight.current.delete(request)
    }
  }
  async function leave() {
    if (leaving.current) return
    leaving.current = true
    clearTimeout(timer.current)
    clearTimeout(retry.current)
    // A broken connection must not trap the guest on the invitation URL.
    // If the server can't be reached, normal idle expiry clears the seat.
    const editorKey = editor.current
    const notify = Promise.allSettled(inFlight.current).then(() =>
      editorKey ? api(path + '/leave', { editor: editorKey }) : undefined,
    )
    await Promise.race([
      notify.catch(() => {}),
      new Promise((resolve) => window.setTimeout(resolve, 2500)),
    ])
    location.replace('/')
  }
  // Reuse the creator's identity even when this browser cannot persist it.
  function adoptEditor(newToken: string, credential: string) {
    editor.current = credential
    try {
      rememberEditor(newToken, credential)
      return true
    } catch {
      return false
    }
  }
  useEffect(() => {
    if (muted || !active) announce(null)
  }, [muted, active, announce])
  const table = useTableFeed(
    active ? token : '',
    (summary) => {
      if ('roach' in summary) {
        if (!muted && latest.current && summary.actor !== latest.current.id)
          announce(summary)
        return
      }
      const event = summary.activity
      if (event?.actor && event.actor === latest.current?.id) {
        if (
          (event.version || 0) > latest.current.version &&
          !sending.current &&
          !draft.current
        ) {
          setConflict(true)
          setError('另一页面已修改你的点菜单')
        }
      } else if (!muted && (latest.current || !event?.actor)) announce(summary)
    },
    () => setRemoved(true),
    reportActivity,
  )
  const opened = table?.meal.opened
  // An idle tab (even with a healthy event stream) must not keep a seat alive.
  // Activity only sends the editor proof, never a draft or a menu request.
  function reportActivity() {
    const now = Date.now()
    if (
      leaving.current ||
      document.hidden ||
      !latest.current ||
      opened === false ||
      removed ||
      now - lastSeen.current < 30_000
    )
      return
    lastSeen.current = now
    void atTable('/presence', { editor: editor.current }).catch((e) => {
      if (e instanceof ApiError && e.status === 404) setRemoved(true)
      else if (e instanceof ApiError && e.status === 409) setError(e.message)
    })
  }
  async function stomp() {
    if (!dishes) return
    const alias =
      mine?.alias ??
      savedGuestAlias() ??
      guestAlias(dishes, await loadAliasPrefixes())
    announce({ roach: alias })
    if (token && mine && opened !== false) {
      // Cosmetic events are best effort, never queue them with order edits.
      void api(path + '/roach', { editor: editor.current }).catch(() => {})
    }
  }
  function remember(value?: Pending) {
    const before = draft.current
    draft.current = value
    setPending(value)
    try {
      if (value) localStorage.setItem(draftKey, JSON.stringify(value))
      else if (
        JSON.parse(localStorage.getItem(draftKey) || 'null')?.mutation ===
        before?.mutation
      )
        localStorage.removeItem(draftKey)
    } catch {
      /* The in-memory draft still retries. */
    }
  }
  function accept(value: Mine) {
    latest.current = value
    setMine(value)
    setError('')
    setConflict(false)
  }
  function backoff(e: ApiError, resume: () => void) {
    const delay = Math.max(1, e.retryAfter) * 1000
    cooling.current = true
    setError(`操作较快，${e.retryAfter} 秒后自动重试`)
    retry.current = window.setTimeout(() => {
      cooling.current = false
      setError('')
      resume()
    }, delay)
  }
  async function flush() {
    const change = draft.current
    if (
      !change ||
      leaving.current ||
      sending.current ||
      joining.current ||
      cooling.current
    )
      return
    sending.current = true
    clearTimeout(retry.current)
    try {
      const saved = await atTable<Mine>('/selection', {
        ...change,
        editor: editor.current,
      })
      accept(saved)
      const next = draft.current
      if (next?.mutation === change.mutation) remember()
      else if (next)
        remember({ ...next, version: saved.version, previous: undefined })
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status === 409) setConflict(true)
        setError(e.message)
        if (e.status === 429) backoff(e, flush)
      } else {
        setError('等待同步，网络恢复后自动重试')
        retry.current = window.setTimeout(flush, 5000)
      }
      return
    } finally {
      sending.current = false
    }
    if (draft.current) void flush()
  }
  const change = useCallback(
    (patch: Partial<Choices>) => {
      const value = latest.current
      if (!value || conflict) return
      if (patch.alias) rememberGuestAlias(patch.alias)
      const current = draft.current || value
      const next: Pending = {
        version: value.version,
        alias: current.alias,
        note: current.note,
        items: current.items,
        ready: false,
        ...patch,
        mutation: proof(),
        previous: sending.current
          ? draft.current?.previous || draft.current?.mutation
          : undefined,
      }
      remember(next)
      if (cooling.current) return
      setError('')
      clearTimeout(timer.current)
      timer.current = window.setTimeout(
        flush,
        next.ready ? 0 : patch.items ? 120 : 550,
      )
    },
    [conflict, token],
  )

  async function join(discard = false) {
    if (
      leaving.current ||
      !token ||
      !dishes ||
      joining.current ||
      sending.current ||
      cooling.current
    )
      return
    joining.current = true
    clearTimeout(retry.current)
    try {
      if (!editor.current) {
        editor.current = localStorage.getItem(key(token)) || proof()
        rememberEditor(token, editor.current)
      }
      const alias = savedGuestAlias() ?? guestAlias(dishes, await loadAliasPrefixes())
      if (leaving.current) return
      const server = await atTable<Mine>('/join', { editor: editor.current, alias })
      lastSeen.current = Date.now()
      accept(server)
      if (!draft.current) {
        try {
          const saved = localStorage.getItem(draftKey)
          if (saved) draft.current = JSON.parse(saved)
        } catch {
          // Keep the server selection if this device has no readable draft.
        }
      }
      const local = draft.current
      if (discard || !local || server.mutation === local.mutation) remember()
      else if (
        server.version === local.version ||
        (server.mutation && server.mutation === local.previous)
      ) {
        remember({ ...local, version: server.version, previous: undefined })
        timer.current = window.setTimeout(flush, 0)
      } else {
        remember(local)
        setConflict(true)
        setError('另一页面已修改你的点菜单，未覆盖对方的修改')
      }
    } catch (e) {
      setError(
        e instanceof DOMException
          ? '请允许本地存储后再加入饭局'
          : (e as Error).message,
      )
      if (e instanceof ApiError && e.status === 429)
        backoff(e, () => join(discard))
      else if (!(e instanceof ApiError || e instanceof DOMException))
        retry.current = window.setTimeout(() => join(), 5000)
    } finally {
      joining.current = false
    }
  }
  useEffect(() => {
    if (!active || !token || opened === false || removed) return
    const online = () => {
      if (!document.hidden) {
        if (draft.current) void flush()
        else void join()
      }
    }
    const resume = () => {
      if (!latest.current) online()
      else reportActivity()
    }
    if (!document.hidden && (!latest.current || !draft.current)) void join()
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', resume)
    const events = ['pointerdown', 'keydown', 'scroll']
    for (const event of events)
      document.addEventListener(event, reportActivity, {
        capture: true,
        passive: true,
      })
    return () => {
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
      for (const event of events)
        document.removeEventListener(event, reportActivity, true)
    }
  }, [active, token, opened === false, removed])
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      clearTimeout(retry.current)
    },
    [],
  )
  useEffect(() => {
    if (!pending) {
      setSlow(false)
      return
    }
    const id = window.setTimeout(() => setSlow(true), 1000)
    return () => clearTimeout(id)
  }, [!!pending])
  function reconnect() {
    if (conflict) {
      if (
        !draft.current ||
        confirm('读取最新点菜单将放弃本页未同步的修改，继续吗？')
      )
        void join(true)
    } else if (draft.current) void flush()
    else void join()
  }
  return {
    removed,
    table,
    mine,
    adoptEditor,
    selection: pending || mine,
    stomp,
    change,
    saving: !!pending,
    slow,
    error,
    cooling: cooling.current,
    conflict,
    reconnect,
    leave,
  }
}
