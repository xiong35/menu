import { useState } from 'react'
import { ChevronRight, MessageSquareText, TriangleAlert } from 'lucide-react'
import { OrderView, Sheet, type Party } from './shared'
import { conflictLabel, dinerRows, type MealInfo } from './mealPreferences'
import { choices, MealNotes } from './ChefMenu'
import { Progress } from './Feedback'

export function MealOrders({ meal, people, info, dishes, refresh, pending }: {
  meal: Party
  people: Party['participants']
  info: MealInfo
  dishes: ReturnType<typeof choices>
  refresh: () => void
  pending: string
}) {
  const [byDish, setByDish] = useState(false)
  const [detail, show] = useState<number | 'review'>()
  const selected = meal.orders.find(o => o.id === detail)
  const rows = dinerRows(meal, people)
  const active = meal.opened ? rows.slice(0, people.length) : rows.filter(r => r.order)
  const saved = meal.opened ? rows.slice(people.length) : []
  const ready = people.filter(p => p.ready).length
  const conflicts = dishes.filter(d => info.byDish.get(d.id)?.conflicts.size)
  const allergy = info.reminders.filter(r => r.allergy)
  const notices = [
    allergy.length && allergy.map(r => r.text).join('、'),
    info.reminders.length > allergy.length && '有忌口',
    conflicts.length && conflicts.length + ' 道菜口味不同',
    info.notes.length && info.notes.length + ' 条留言',
  ].filter(Boolean)
  function diner({ key, name, status, order }: typeof rows[number]) {
    const content = (
      <>
        <bdi>{name}</bdi>
        {meal.opened && <span className="diner-state" data-ready={status === '已点好'}>{status}</span>}
        <span className="diner-items">{order?.items.map(i => i.name).join('、') || '还没选菜'}</span>
        {order?.note && <MessageSquareText size={14} aria-label="有留言" />}
        {order && <ChevronRight size={15} />}
      </>
    )
    return order ? (
      <button className="diner-line" key={key} onClick={() => show(order.id)}>{content}</button>
    ) : <div className="diner-line" key={key}>{content}</div>
  }
  function requests(id: number) {
    return info.byDish.get(id)?.requests.map(r => (
      <button className="diner-line" key={r.id} onClick={() => show(r.id)}>
        <bdi>{r.who}</bdi>
        <span className="diner-items">{r.choices.join(' · ') || '默认口味'}</span>
        <ChevronRight size={15} />
      </button>
    ))
  }
  return (
    <>
      <div className="line order-progress">
        <b>{meal.opened
          ? ready + ' 人已点好 · ' + (people.length - ready) + ' 人点菜中'
          : '已截止 · ' + meal.orders.length + ' 份点单'}</b>
        <button className="link" disabled={!!pending} onClick={refresh}>
          {pending === 'refresh' ? <Progress>刷新中</Progress> : '刷新记录'}
        </button>
      </div>
      {!!notices.length && (
        <button className="order-notice" onClick={() => show('review')}>
          <TriangleAlert size={15} />
          <span className="grow">{notices.join(' · ')}</span>
          核对 <ChevronRight size={14} />
        </button>
      )}
      <div className="subtabs order-views">
        <button aria-pressed={!byDish} onClick={() => setByDish(false)}>按人看</button>
        <button aria-pressed={byDish} onClick={() => setByDish(true)}>按菜看</button>
      </div>
      {byDish ? dishes.map(d => {
        const label = conflictLabel(info.byDish.get(d.id))
        return (
          <section className="request-group" key={d.id}>
            <div className="line"><b>{d.name}</b><small>{d.count} 人想吃</small></div>
            {label && <strong>{label}</strong>}
            {requests(d.id)}
          </section>
        )
      }) : (
        <>
          {active.map(diner)}
          {!!saved.length && (
            <details className="saved-orders">
              <summary>保留点单 · {saved.length} 份</summary>
              {saved.map(diner)}
            </details>
          )}
        </>
      )}
      {!meal.orders.length && (byDish || !active.length) && (
        <p className="muted">{meal.opened ? '还没有人选菜，可以先邀请朋友。' : '这桌没有点单记录。'}</p>
      )}
      {detail === 'review' ? (
        <Sheet title="核对点单" close={() => show(undefined)}>
          <div className="body">
            <MealNotes info={info} all />
            {conflicts.map(d => (
              <section key={d.id} className="request-group">
                <b>{d.name}</b>
                <strong>{conflictLabel(info.byDish.get(d.id))}</strong>
                {requests(d.id)}
              </section>
            ))}
            <h3>原始点单</h3>
            {meal.orders.map(order => <OrderView key={order.id} r={order} />)}
          </div>
        </Sheet>
      ) : detail !== undefined && (
        <Sheet title="原始点单" close={() => show(undefined)}>
          <div className="body">
            {selected
              ? <OrderView r={selected} />
              : <p>这份点单已清空。</p>}
          </div>
        </Sheet>
      )}
    </>
  )
}
