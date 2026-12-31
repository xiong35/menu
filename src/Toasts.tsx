import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import {
  BookOpen,
  BugOff,
  Check,
  ChefHat,
  ConciergeBell,
  Info,
  Users,
} from 'lucide-react'
import type { Table } from './useTableFeed'
import './toasts.css'

function Toast({
  text,
  alias,
  icon: Icon = Info,
}: {
  text: string
  alias?: string
  icon?: typeof Info
}) {
  return (
    <span className="toast">
      <span className="toast-mark" aria-hidden="true">
        <Icon size={12} />
      </span>
      <span className="toast-copy">
        {alias && (
          <>
            <strong>{alias}</strong>{' '}
          </>
        )}
        {text}
      </span>
    </span>
  )
}

const activityIcons = {
  roach: BugOff,
  info: Info,
  selection: ConciergeBell,
  joined: Users,
  ready: Check,
  closed: ChefHat,
  reopened: BookOpen,
}

type Notice = {
  kind: keyof typeof activityIcons
  alias?: string
  id: number
  text: string
  expires: number
  actor?: number
  added?: number
}

export type Announce = (table: Table | { roach: string } | null) => void

export function useToasts() {
  const [toasts, setToasts] = useState<Notice[]>([])
  const sequence = useRef(0)
  const nextExpiry = toasts[0]?.expires
  useEffect(() => {
    if (!nextExpiry) return
    const timer = window.setTimeout(
      () => {
        const now = Date.now()
        setToasts((items) => items.filter((item) => item.expires > now))
      },
      Math.max(0, nextExpiry - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [nextExpiry])

  const say = useCallback((text: string) => {
    const notice = {
      id: ++sequence.current,
      expires: Date.now() + 3000,
      kind: 'info' as const,
      text,
    }
    setToasts((items) => {
      const rest = items.filter(
        (item) => item.kind !== 'info' || (text && item.text !== text),
      )
      return text ? [...rest.slice(-2), notice] : rest
    })
  }, [])

  const announce = useCallback<Announce>((table) => {
    if (!table) {
      setToasts((items) =>
        items.some((item) => item.kind !== 'info')
          ? items.filter((item) => item.kind === 'info')
          : items,
      )
      return
    }
    if (
      document.hidden ||
      document.querySelector('dialog[open], input:focus, textarea:focus')
    )
      return
    const now = Date.now()
    const notice = { id: ++sequence.current, expires: now + 3000 }
    if ('roach' in table) {
      const alias = table.roach
      setToasts((items) => [
        ...items.slice(-2),
        { ...notice, kind: 'roach', alias, text: '踩死了一只蟑螂' },
      ])
      return
    }
    if (!table.activity) return
    const { actor, alias = '同桌', kind, added } = table.activity
    if (kind === 'selection' && actor && added?.length) {
      const dish = table.counts.find((c) => c.id === added[0])
      if (!dish) return
      setToasts((items) => {
        const previous = items.find(
          (item) => item.actor === actor && item.expires > now,
        )
        const count = (previous?.added ?? 0) + added.length
        const text = count > 1 ? '加了 ' + count + ' 道菜' : '加了' + dish.name
        return [
          ...items.filter((item) => item !== previous).slice(-2),
          { ...notice, kind, actor, added: count, alias, text },
        ]
      })
      return
    }
    let message: { text: string; alias?: string }
    switch (kind) {
      case 'closed':
        message = { text: '已截止点菜' }
        break
      case 'reopened':
        message = { text: '已重新开放点菜' }
        break
      case 'joined':
        message = { alias, text: '加入了饭局' }
        break
      case 'ready':
        message =
          table.ready === table.participants
            ? { text: '大家都点好了' }
            : { alias, text: '点好了' }
        break
      default:
        return
    }
    setToasts((items) => [...items.slice(-2), { ...notice, kind, ...message }])
  }, [])
  return { toasts, say, announce }
}

export function ToastStack({ items }: { items: Notice[] }) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  const [offset, setOffset] = useState(0)
  useLayoutEffect(() => {
    if (!items.length) return
    // Native dialogs live above the normal stacking order.
    const modal = document.querySelector<HTMLDialogElement>('dialog[open]')
    setDialog(modal)
    const bars = modal
      ? modal.querySelectorAll('.sheet footer, .sheet .invite-actions')
      : document.querySelectorAll('.dock, .restaurant .index-rail')
    function measure() {
      let height = 0
      for (const bar of bars) {
        if (!modal && getComputedStyle(bar).position !== 'fixed') continue
        height = Math.max(
          height,
          window.innerHeight - bar.getBoundingClientRect().top + 9,
        )
      }
      setOffset(height)
    }
    measure()
    const observer = new ResizeObserver(measure)
    bars.forEach((bar) => observer.observe(bar))
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [items])

  const stack = (
    <div
      className="toast-stack"
      role="status"
      aria-atomic="false"
      aria-relevant="additions"
      style={offset ? { bottom: offset } : undefined}
    >
      {items.map((item) => (
        <Toast
          key={item.id}
          text={item.text}
          alias={item.alias}
          icon={activityIcons[item.kind]}
        />
      ))}
    </div>
  )
  return dialog && items.length ? createPortal(stack, dialog) : stack
}
