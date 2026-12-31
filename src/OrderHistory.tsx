import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Link2 } from 'lucide-react'
import { api, copy, type Message, type Receipt } from './shared'
import { groupReceipts } from './guestOrders'
import './history.css'

export function InviteActions({
  token,
  say,
  onContinue,
}: {
  token: string
  say: Message
  onContinue?: () => void
}) {
  const path = '/i/' + encodeURIComponent(token)
  return (
    <div className="invite-actions">
      <button
        className="soft"
        onClick={() =>
          copy(location.origin + path, () => say('邀请链接已复制'))
        }
      >
        <Link2 size={16} /> 复制邀请链接
      </button>
      {onContinue ? (
        <button type="button" className="primary" onClick={onContinue}>
          去新饭局点菜 <ArrowRight size={16} />
        </button>
      ) : (
        <a className="primary" href={path}>
          进入饭局 <ArrowRight size={16} />
        </a>
      )}
    </div>
  )
}

type MealInfo = {
  token: string
  title: string
  state: 'open' | 'closed' | 'past'
}

const labels = {
  open: '点菜中',
  closed: '已截止',
  past: '已过期',
  missing: '链接失效',
}

function useReceiptMeals(groups: Receipt[][]) {
  const [meals, setMeals] = useState<Map<string, MealInfo>>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const tokens = groups.flatMap(([order]) =>
      order.invite ? [order.invite] : [],
    )
    if (!tokens.length) return
    let disposed = false
    let loading = false
    async function refresh() {
      if (loading || document.hidden) return
      loading = true
      try {
        const rows = await api<MealInfo[]>('receipt-meals', { tokens })
        if (disposed) return
        setMeals(new Map(rows.map((row) => [row.token, row])))
        setFailed(false)
      } catch {
        if (!disposed) setFailed(true)
      } finally {
        loading = false
      }
    }
    void refresh()
    const interval = window.setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      disposed = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [groups])
  return { meals, failed }
}

const timestamp = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function ReceiptDetails({ order }: { order: Receipt }) {
  return (
    <section className="receipt-details">
      <div className="receipt-meta">
        <span>
          订单 #{order.id} · {order.items.length} 道菜
        </span>
        <time>{timestamp.format(order.updated * 1000)}</time>
      </div>
      <ul>
        {order.items.map((item) => (
          <li key={item.id}>
            <span>{item.name}</span>
            {!!item.choices.length && <small>{item.choices.join(' · ')}</small>}
          </li>
        ))}
      </ul>
      {order.note && <p>留言 · {order.note}</p>}
    </section>
  )
}

export function OrderHistory({
  orders,
  say,
}: {
  orders: Receipt[]
  say: Message
}) {
  const groups = useMemo(() => groupReceipts(orders), [orders])
  const { meals, failed } = useReceiptMeals(groups)
  return (
    <div className="meal-history">
      {failed && <small role="status">饭局状态暂时无法更新</small>}
      {groups.map((group) => {
        const first = group[0]
        const token = first.invite
        const meal = token ? meals?.get(token) : undefined
        const state = meal?.state ?? (token && meals ? 'missing' : undefined)
        return (
          <article
            className="meal-receipt"
            key={first.id}
            data-muted={!!state && state !== 'open'}
          >
            <header>
              <h3>{meal?.title || first.meal || '饭局记录'}</h3>
              {state && <span>{labels[state]}</span>}
            </header>
            {group.map((order) => (
              <ReceiptDetails order={order} key={order.id} />
            ))}
            {token && <InviteActions token={token} say={say} />}
          </article>
        )
      })}
    </div>
  )
}
