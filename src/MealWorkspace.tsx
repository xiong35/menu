import { useState } from 'react'
import { ArrowLeftRight, RefreshCw, Link2, Pencil, Plus, Trash } from 'lucide-react'
import { copy, partySize, Sheet, when, type Dashboard, type Message, type Party } from './shared'
import { choices, ChefMenu, MealNotes } from './ChefMenu'
import { currentMeal, mealInfo } from './mealPreferences'
import { currentMenu, shoppingFor, purchaseChange } from './liveMenu'
import { ShoppingList } from './ShoppingList'
import { MealOrders } from './MealOrders'
import { Progress } from './Feedback'
import './kitchen.css'

const steps = ['点单', '菜单', '采购'] as const
export type MealStep = typeof steps[number]

function MealPicker({ meals, current, choose, create, close, refresh, busy }: {
  meals: Party[]
  current: Party
  choose: (id: number) => void
  create: () => void
  close: () => void
  refresh: () => void
  busy: boolean
}) {
  const now = Date.now()
  const live = meals.filter(m => currentMeal(m, now))
  const occupied = (m: Party) => m.orders.length || m.participants.length || m.plan.length || m.starts
  const groups = [
    { name: '当前饭局', rows: live.filter(occupied) },
    { name: '空桌', rows: live.filter(m => !occupied(m)) },
    { name: '历史饭局', rows: meals.filter(m => !currentMeal(m, now)) },
  ].filter(group => group.rows.length)
  return (
    <Sheet title="换桌" busy={busy} close={close}>
      <div className="body meal-groups">
        {groups.map(({ name, rows }, i) => (
          <details key={name} open={i === 0}>
            <summary>{name}（{rows.length}）</summary>
            {rows.map(m => (
              <button key={m.id} disabled={busy} className="line wide" aria-pressed={m.id === current.id}
                onClick={() => { close(); choose(m.id) }}>
                <span>#{m.id} · {m.title}<small>{when(m.starts)}</small></span>
                <small>{m.opened ? '点菜中' : '已截止'} · {m.orders.length} 单</small>
              </button>
            ))}
          </details>
        ))}
      </div>
      <footer>
        <button className="soft" disabled={busy} onClick={refresh}>
          {busy ? <Progress>刷新中</Progress> : '刷新饭局'}
        </button>
        <button className="primary grow" disabled={busy} onClick={() => { close(); create() }}>
          <Plus /> 新建饭局
        </button>
      </footer>
    </Sheet>
  )
}

type Action = (url: string, data?: unknown, del?: boolean) => Promise<boolean>

function ManageMeal({ meal: m, edit, act, pending, close }: {
  meal: Party
  edit: () => void
  act: Action
  pending: string
  close: () => void
}) {
  const busy = !!pending
  const path = 'meals/' + m.id
  async function remove() {
    if (!confirm('删除饭局「' + m.title + '」？邀请链接将失效，删除后无法恢复。')) return
    if ((m.created_by === 'legacy' || m.last_activity_at != null || m.orders.length || m.plan.length)
        && !confirm('点菜记录、留言、菜单和采购清单都将删除。确认永久删除？')) return
    if (await act(path + '?revision=' + m.revision, undefined, true)) close()
  }
  return (
    <Sheet title="管理饭局" subtitle={m.title} busy={busy} close={close}>
      <div className="body meal-management">
        <div>{when(m.starts)} · {partySize(m.guests)}</div>
        {m.opened && m.expiresAt && (
          <small>
            {new Date(m.expiresAt * 1000).toLocaleString('zh-CN', {
              month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
              hour12: false, timeZone: 'Asia/Shanghai',
            })}
            {!m.starts && !m.last_activity_at && m.created_by !== 'legacy'
              ? ' 后清理空桌' : ' 自动截止'}
          </small>
        )}
        <button className="soft" disabled={busy} onClick={() => { close(); edit() }}>
          <Pencil /> 编辑饭局
        </button>
        <button className="soft" disabled={busy} onClick={async () => {
          if (await act(path, { ...m, opened: !m.opened })) close()
        }}>
          {pending === path ? <Progress>更新中</Progress> : m.opened ? '截止点菜' : '重新开放'}
        </button>
        <div className="delete-meal">
          <button className="link" disabled={busy} onClick={remove}>
            <Trash /> {pending.startsWith('delete:') ? <Progress>删除中</Progress> : '永久删除饭局'}
          </button>
        </div>
      </div>
    </Sheet>
  )
}

export function MealWorkspace({
  meal: m, dash, people, step, go, choose, create, edit, refresh, pending, say, act,
}: {
  meal: Party
  dash: Dashboard
  people: Party['participants']
  step: MealStep
  go: (step: MealStep) => void
  choose: (id: number) => void
  create: () => void
  edit: () => void
  refresh: () => Promise<boolean>
  pending: string
  say: Message
  act: Action
}) {
  const [dialog, show] = useState<'switch' | 'manage'>()
  const [pendingOnly, filter] = useState(true)
  const busy = !!pending
  const menu = currentMenu(m, dash.dishes)
  const info = mealInfo(m, dash.dishes, menu)
  const dishes = choices(m)
  const { items, extra } = shoppingFor(menu, m.shopping)
  const close = () => show(undefined)
  const [reviewed, markReviewed] = useState(m.orders)
  function requests(orders: Party['orders']) {
    const byDish = new Map<number, string[]>()
    for (const order of orders)
      for (const item of order.items) {
        const group = byDish.get(item.id) ?? []
        group.push(JSON.stringify([order.id, item.choices, order.note]))
        byDish.set(item.id, group)
      }
    return byDish
  }
  const before = requests(reviewed)
  const now = requests(m.orders)
  const changes = new Set([...before.keys(), ...now.keys()].filter(id =>
    JSON.stringify(before.get(id)) !== JSON.stringify(now.get(id))))
  return (
    <>
      <section className="panel table-heading">
        <div className="line">
          <h2>{m.title} <small>#{m.id}</small></h2>
          <button className="link" disabled={busy} onClick={() => show('switch')}>
            <ArrowLeftRight /> 换桌
          </button>
          <button className="link" disabled={busy} onClick={() => show('manage')}>管理</button>
        </div>
        <div className="table-time">
          {when(m.starts)} · {partySize(m.guests)} · {m.opened ? '点菜中' : '已截止'}
        </div>
        <div className="line table-actions">
          <button className="link" disabled={busy} onClick={() => refresh()}><RefreshCw /> 刷新</button>
          <button className="link" onClick={() => copy(location.origin + '/i/' + m.token, say)}>
            <Link2 /> {m.opened ? '复制邀请' : '复制菜单链接'}
          </button>
        </div>
        {m.mailStatus === 'failed' && <p role="alert">饭局汇总邮件发送失败</p>}
      </section>
      <nav className="subtabs kitchen-steps" aria-label="本桌操作">
        {steps.map(s => (
          <button key={s} aria-pressed={step === s} disabled={busy} onClick={() => go(s)}>{s}{s === '菜单' && !!changes.size && ' · ' + changes.size}</button>
        ))}
      </nav>
      <section className="panel table-work">
        {step === '点单' ? (
          <MealOrders catalog={dash.dishes} meal={m} people={people} info={info} dishes={dishes} />
        ) : step === '菜单' ? (
          <>
            {!!changes.size && <div className="line menu-changes">
              <span className="grow">点单有变化 · {[...changes].map(id =>
                (now.has(id) ? before.has(id) ? '更新' : '新增' : '取消') +
                (dash.dishes.find(d => d.id === id)?.name ?? '#' + id)).join('、')}</span>
              <button className="link" onClick={() => markReviewed(m.orders)}>知道了</button>
            </div>}
            <ChefMenu meal={m} dash={dash} menu={menu} info={info} busy={busy} changes={changes}
              change={(id, mode, serving) => act('menu/' + m.id + '/' + id + '?revision=' + m.revision, { mode, serving })} />
          </>
        ) : (
          <>
            <MealNotes info={info} alertsOnly />
            <div className="line"><b className="grow">采购清单 · 按当前菜单计算</b>
              <button className="link" disabled={busy} onClick={() => go('菜单')}>调整菜单</button>
            </div>
            {items.length ? (
              <ShoppingList items={items} busy={busy} pendingOnly={pendingOnly} filter={filter}
                toggle={index => act('purchases/' + m.id, purchaseChange(items[index]))}
                copyList={text => copy(text, say)} />
            ) : <p className="muted">{menu.length ? '这些菜还没有填写食材。' : '有菜品后会自动汇总食材。'}</p>}
            {!!extra.length && <section className="meal-notes">
              <b>已买多余食材</b>
              {extra.map((item, i) => <p key={i}>{item.name} · {item.amount == null ? '适量' : item.amount + item.unit}</p>)}
            </section>}
          </>
        )}
      </section>
      {dialog === 'switch' && (
        <MealPicker meals={dash.meals} current={m} choose={choose} create={create}
          close={close} refresh={() => refresh()} busy={busy} />
      )}
      {dialog === 'manage' && (
        <ManageMeal meal={m} edit={edit} act={act} pending={pending} close={close} />
      )}
    </>
  )
}
