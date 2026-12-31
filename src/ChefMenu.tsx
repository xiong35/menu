import { Progress } from './Feedback'
import { ThemeAvatar } from './Skin'
import { useState, useEffect } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChefHat,
  ChevronRight,
  Pencil,
  Plus,
  Minus,
  Split,
  TriangleAlert,
} from 'lucide-react'
import { Art } from './Art'
import { DishBrowser, DishOptions, useDishFilters } from './DishBrowser'
import {
  OrderView,
  Sheet,
  when,
  partySize,
  useUnsavedChanges,
  type Party,
  type Serving,
  type Preparation,
  type Dashboard,
  type Dish,
} from './shared'
import {
  allergyWords,
  dinerRows,
  mealInfo,
  conflictLabel,
  suggestSplit,
  flavor,
  portions,
  type MealInfo,
} from './mealPreferences'
import './chef.css'

export function choices(m: Party) {
  const all = new Map<number, { id: number; name: string; count: number }>()
  for (const o of m.orders)
    for (const d of o.items) {
      all.set(d.id, {
        id: d.id,
        name: d.name,
        count: (all.get(d.id)?.count || 0) + 1,
      })
    }
  return [...all.values()].sort((a, b) => b.count - a.count)
}

function guestFlavors(info: MealInfo, id: number) {
  const hints = info.byDish
    .get(id)
    ?.requests.map((r) => r.choices.join(' · '))
    .filter(Boolean)
  return [...new Set(hints)].join(' / ')
}

function RecipeLines({ item }: { item: Serving }) {
  if (item.variants?.length)
    return (
      <ol className="recipe-lines">
        {item.variants.map((v, i) => (
          <li key={i}>
            <b>{v.servings} 份</b> {flavor(v) || '默认做法'}
          </li>
        ))}
      </ol>
    )
  return flavor(item) ? <small>{flavor(item)}</small> : null
}

export function FinalDishes({ party, info }: { party: Party; info: MealInfo }) {
  return (
    <div className="final-dishes">
      {party.plan.map((d) => (
        <div key={d.id}>
          <b>
            {d.name} × {d.servings}
          </b>
          <RecipeLines item={d} />
          {guestFlavors(info, d.id) && !d.variants?.length && (
            <small>客人选了 {guestFlavors(info, d.id)}</small>
          )}
        </div>
      ))}
    </div>
  )
}

export function MealNotes({
  info,
  all = false,
  alertsOnly = false,
}: {
  info: MealInfo
  all?: boolean
  alertsOnly?: boolean
}) {
  const alerts = info.reminders.filter((r) => r.allergy)
  const avoid = info.reminders.filter((r) => !r.allergy)
  return (
    <>
      {alerts.length > 0 && (
        <section className="food-alert">
          <b>
            <TriangleAlert size={15} />
            请核对过敏和不耐受信息
          </b>
          {alerts.map((r) => (
            <div key={r.text}>
              {r.text}
              <small>{[...r.sources].join('、')}</small>
            </div>
          ))}
        </section>
      )}
      {!alertsOnly && avoid.length > 0 && (
        <section className="food-reminders">
          <b>本桌忌口</b>
          {avoid.map((r) => (
            <div key={r.text}>
              <strong>{r.text}</strong>
              <small>{[...r.sources].join('、')}</small>
            </div>
          ))}
        </section>
      )}
      {all && !!info.notes.length && (
        <div className="meal-notes">
          <b>客人留言</b>
          {info.notes.map((o) => (
            <p key={o.id}>
              {o.who} · {o.note}
            </p>
          ))}
        </div>
      )}
    </>
  )
}

function Preferences({ info, id }: { info: MealInfo; id: number }) {
  const dish = info.byDish.get(id)
  if (!dish) return null
  const label = conflictLabel(dish)
  return (
    <>
      {label && (
        <div className="taste-warning">
          <Split size={14} />
          {label}
        </div>
      )}
      {dish.requests.map((r) => (
        <p className="request-line" key={r.id}>
          <b>{r.who}</b> ·{' '}
          {r.choices.length
            ? r.choices.map((c, i) => (
                <span
                  key={i}
                  className={allergyWords.test(c) ? 'alert-text' : ''}
                >
                  {i > 0 ? ' · ' : ''}
                  {c}
                </span>
              ))
            : '默认口味'}
        </p>
      ))}
    </>
  )
}

// This view consumes the kitchen's authenticated snapshot and existing feed.
// It never mounts a guest session or initializes the editable serving plan.
export function MenuPreview({
  party, people, dash, close, refresh, refreshing, error,
}: {
  party: Party
  people: Party['participants']
  dash: Dashboard
  close: () => void
  refresh: () => void
  refreshing: boolean
  error: string
}) {
  const filters = useDishFilters()
  const [detail, setDetail] = useState<Dish>()
  const rows = dinerRows(party, people)
  const info = mealInfo(party, dash.dishes)
  const counts = choices(party)
  return (
    <>
      <header className="top">
        <div className="wrap line">
          <div className="brand">
            <ThemeAvatar />
            厨房 · 菜单预览
          </div>
          <button className="manage-link" onClick={close}>
            <ArrowLeft size={16} /> 回厨房
          </button>
        </div>
      </header>
      <div className="wrap restaurant chef">
        <main className="guest">
          <section className="panel chef-summary">
            <div className="line">
              <h2>{party.title}</h2>
              <button className="link" disabled={refreshing} onClick={refresh}>
                {refreshing ? <Progress>刷新中</Progress> : '刷新记录'}
              </button>
            </div>
            <small>
              {party.opened
                ? `${people.length} 人在桌 · ${people.filter(p => p.ready).length} 人点好`
                : '已截止'}
              {' · '}{counts.length} 道菜
            </small>
            {error && <p role="alert">{error}</p>}
            <ul className="diner-orders" aria-label="点菜进度">
              {rows.map(({ key, name, status, order }) => (
                <li key={key}>
                  <div className="line">
                    <bdi>{name}</bdi>
                    <small>{status}</small>
                  </div>
                  {order ? (
                    <>
                      {order.items.map(item => (
                        <div key={item.id}>
                          {item.name}{' '}<small>{item.choices.join(' · ')}</small>
                        </div>
                      ))}
                      {order.note && <div>留言 · {order.note}</div>}
                    </>
                  ) : <small>还没选菜</small>}
                </li>
              ))}
            </ul>
            {!rows.length && <div className="muted">暂无点菜记录</div>}
          </section>
          <DishBrowser
            chef
            filters={filters}
            categories={dash.categories}
            dishes={dash.dishes.filter(d => d.active)}
            counts={counts}
            setCurrent={setDetail}
            selection={() => undefined}
            renderAction={() => null}
            description={d =>
              info.byDish.get(d.id)?.requests.map(r => r.who).join('、') ?? ''
            }
          />
        </main>
      </div>
      {detail && (
        <Sheet title={detail.name} close={() => setDetail(undefined)}>
          <div className="body">
            {detail.intro && <p>{detail.intro}</p>}
            <p className="muted">{detail.ingredients.map(i => i.name).join(' · ')}</p>
            {info.byDish.has(detail.id)
              ? <Preferences info={info} id={detail.id} />
              : <p>还没有人点这道菜</p>}
          </div>
        </Sheet>
      )}
    </>
  )
}

function menuDishes(
  m: Party,
  dash: Dashboard,
  counts: ReturnType<typeof choices>,
) {
  const saved = new Map(m.plan.map((d) => [d.id, d]))
  const dishes = new Map(dash.dishes.map((d) => [d.id, d]))
  // Keep previous requests editable even after a dish is deleted or renamed.
  for (const row of [...counts, ...m.plan]) {
    const live = dishes.get(row.id)
    const prior = saved.get(row.id)
    if (!live)
      dishes.set(row.id, {
        id: row.id,
        name: row.name,
        category: 0,
        art: 0,
        image: '',
        url: '',
        intro: '',
        ingredients: prior?.ingredients || [],
        options: [],
        active: false,
        featured: false,
      })
    else if (prior)
      dishes.set(row.id, {
        ...live,
        name: prior.name,
        ingredients: prior.ingredients || live.ingredients,
      })
  }
  const order = new Set([...counts, ...m.plan, ...dash.dishes].map((d) => d.id))
  return Array.from(order, (id) => dishes.get(id)!)
}

function Stepper({
  name,
  value,
  change,
  min = 0,
  max = 99,
}: {
  name: string
  value: number
  change: (n: number) => void
  min?: number
  max?: number
}) {
  return (
    <div className="stepper">
      <button
        className="icon"
        disabled={value <= min}
        aria-label={name + '减少'}
        onClick={() => change(value - 1)}
      >
        <Minus size={16} />
      </button>
      <b>{value}</b>
      <button
        className="icon"
        disabled={value >= max}
        aria-label={name + '增加'}
        onClick={() => change(value + 1)}
      >
        <Plus size={16} />
      </button>
    </div>
  )
}

function ChefDish({
  dish: d,
  info,
  item,
  close,
  done,
}: {
  dish: Dish
  info: MealInfo
  item?: Serving
  close: () => void
  done: (s?: Serving) => void
}) {
  const [initial] = useState<Preparation[]>(() =>
    item?.variants?.length
      ? item.variants
      : [
          {
            servings: item?.servings || 1,
            answers: item?.answers || {},
            note: item?.note || '',
          },
        ],
  )
  const [parts, setParts] = useState(initial)
  const [active, select] = useState(0)
  const part = parts[active]
  const total = portions(parts)
  const split = parts.length > 1
  const dirty = JSON.stringify(initial) !== JSON.stringify(parts)
  const requested = info.byDish.get(d.id)
  const suggestion =
    split || flavor(part) ? undefined : suggestSplit(d, requested)
  function patch(update: Partial<Preparation>) {
    setParts(parts.map((v, i) => (i === active ? { ...v, ...update } : v)))
  }
  function add() {
    const next = [...parts]
    if (!split && part.servings > 1)
      next[0] = { ...part, servings: part.servings - 1 }
    next.push({ servings: 1 })
    setParts(next)
    select(next.length - 1)
  }
  function separate() {
    if (!suggestion) return
    const { parts: proposed } = suggestion
    setParts(
      proposed.map((p, i) => ({
        ...p,
        servings: i === 0 ? Math.max(1, total - proposed.length + 1) : 1,
      })),
    )
    select(0)
  }
  function remove() {
    if (
      (flavor(part) || part.servings > 1) &&
      !confirm(
        '移除做法 ' + (active + 1) + ' 和对应的 ' + part.servings + ' 份菜品？',
      )
    )
      return
    setParts(parts.filter((_, i) => i !== active))
    select(Math.max(0, active - 1))
  }
  function finish() {
    const clean = parts.map((v) => ({ ...v, note: v.note?.trim() }))
    done(
      split
        ? { id: d.id, servings: total, variants: clean }
        : { id: d.id, ...clean[0] },
    )
  }
  return (
    <Sheet title={d.name} dirty={dirty} close={close}>
      <div className="body chef-recipe">
        <div className="line chef-detail">
          <div className="dish-thumb">
            <Art {...d} />
          </div>
          <div className="grow">
            <b>
              {split
                ? parts.length + ' 种做法 · 共 ' + total + ' 份'
                : '做几份'}
            </b>
            {!!d.ingredients.length && (
              <small>{d.ingredients.map((i) => i.name).join('、')}</small>
            )}
          </div>
          {!split && (
            <Stepper
              name={d.name}
              min={1}
              value={total}
              change={(n) => patch({ servings: n })}
            />
          )}
        </div>
        {d.memo && <p>{d.memo}</p>}
        <MealNotes info={info} alertsOnly />
        {requested && (
          <section className="meal-notes">
            <b>客人怎么点的</b>
            <Preferences info={info} id={d.id} />
            {suggestion && (
              <button className="link split-suggest" onClick={separate}>
                <Split size={14} />按{suggestion.name}拆成{' '}
                {suggestion.parts.length} 种做法
              </button>
            )}
          </section>
        )}
        <div className="line variant-heading">
          <b>{split ? '分别设置做法' : '大厨做法'}</b>
          <button
            className="link"
            onClick={add}
            disabled={split && total >= 99}
          >
            <Plus size={16} />
            {split ? '添加做法' : '拆分做法'}
          </button>
        </div>
        {split && (
          <>
            <div className="variant-list" role="group" aria-label="切换做法">
              {parts.map((v, i) => (
                <button
                  key={i}
                  aria-label={'做法 ' + (i + 1)}
                  aria-pressed={i === active}
                  onClick={() => select(i)}
                  ref={(el) => {
                    if (el && i === active) {
                      const parent = el.parentElement!
                      if (
                        el.offsetLeft < parent.scrollLeft ||
                        el.offsetLeft + el.offsetWidth >
                          parent.scrollLeft + parent.clientWidth
                      )
                        parent.scrollLeft = el.offsetLeft
                    }
                  }}
                >
                  <b>
                    做法 {i + 1} · {v.servings} 份
                  </b>
                  <span>{flavor(v) || '默认做法'}</span>
                </button>
              ))}
            </div>
            <div className="line variant-count">
              <b>做法 {active + 1} 份数</b>
              <Stepper
                name={'做法 ' + (active + 1)}
                value={part.servings}
                min={1}
                max={99 - total + part.servings}
                change={(n) => patch({ servings: n })}
              />
              <button className="link remove-variant" onClick={remove}>
                移除做法
              </button>
            </div>
          </>
        )}
        <DishOptions
          chef
          dish={d}
          answers={part.answers || {}}
          set={(answers) => patch({ answers })}
        />
        <label className="option">
          <b>大厨备注</b>
          <input
            maxLength={300}
            placeholder="例如，给小雨单独盛一份"
            value={part.note || ''}
            onChange={(e) => patch({ note: e.target.value })}
          />
        </label>
      </div>
      <footer>
        {item && (
          <button className="soft" onClick={() => done()}>
            {split ? '移除整道菜' : '移除'}
          </button>
        )}
        <button className="primary grow" onClick={finish}>
          {item ? '保存修改' : '加入菜单'}
          {split ? ' · 共 ' + total + ' 份' : ''}
        </button>
      </footer>
    </Sheet>
  )
}

export function ChefMenu({
  party: m,
  waiting,
  dash,
  save,
  close,
  busy,
  changed,
  refreshing,
  error,
  reload,
}: {
  party: Party
  waiting: number
  dash: Dashboard
  save: (url: string, data: Serving[]) => Promise<unknown>
  close: () => void
  busy: boolean
  changed: boolean
  refreshing: boolean
  error: string
  reload: () => Promise<boolean>
}) {
  const counts = choices(m)
  const dishes = menuDishes(m, dash, counts)
  const [originalDishes] = useState(dishes)
  const [initial] = useState<Serving[]>(() =>
    m.plan.length
      ? m.plan.map(({ id, servings, answers, note, variants }) => ({
          variants,
          id,
          servings,
          answers,
          note,
        }))
      : counts.map(({ id }) => ({ id, servings: 1 })),
  )
  const [draft, update] = useState(initial)
  const info = mealInfo(m, dishes, draft)
  const [current, edit] = useState<Dish>()
  const [review, showReview] = useState(false)
  const [orders, showOrders] = useState(false)
  const filters = useDishFilters()
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft)
  useUnsavedChanges(dirty)
  useEffect(() => {
    window.scrollTo(0, 0)
    return () => window.scrollTo(0, 0)
  }, [])
  function exit() {
    if (!dirty || confirm('最终菜单还没有保存，确定放弃修改并返回厨房吗？'))
      close()
  }
  function change(id: number, item?: Serving) {
    update((prev) =>
      !item || !item.servings
        ? prev.filter((d) => d.id !== id)
        : prev.some((d) => d.id === id)
          ? prev.map((d) => (d.id === id ? item : d))
          : [...prev, item],
    )
  }
  const find = (id: number) => draft.find((s) => s.id === id)
  const total = draft.reduce((n, s) => n + s.servings, 0)
  const notes = m.orders.filter((o) => o.note)
  const missed = counts.filter((d) => !find(d.id))
  function rows(compact: boolean) {
    return draft.map((item) => {
      const d =
        dishes.find((x) => x.id === item.id) ||
        originalDishes.find((x) => x.id === item.id)
      if (!d) return null
      return (
        <div className="portion" key={d.id}>
          <div className="line">
            <button className="chef-edit" onClick={() => edit(d)}>
              <b>
                {d.name} <Pencil size={13} />
              </b>
              {!item.variants?.length && (
                <small>
                  {flavor(item) ||
                    (info.byDish.has(d.id)
                      ? compact
                        ? guestFlavors(info, d.id) || '客人点菜'
                        : ''
                      : '大厨加菜')}
                </small>
              )}
            </button>
            {item.variants?.length ? (
              <button className="link" onClick={() => edit(d)}>
                共 {item.servings} 份 <ChevronRight size={15} />
              </button>
            ) : (
              <Stepper
                name={d.name}
                value={item.servings}
                change={(n) => change(d.id, { ...item, servings: n })}
              />
            )}
          </div>
          {!!item.variants?.length && <RecipeLines item={item} />}
          {!compact && <Preferences info={info} id={d.id} />}
        </div>
      )
    })
  }
  return (
    <>
      <header className="top guest-top">
        <div className="wrap line">
          <div className="brand">
            <ThemeAvatar />
            {m.plan.length ? '调整菜单' : '定菜单'}
          </div>
          <button className="manage-link" onClick={exit}>
            <ArrowLeft size={16} />
            回厨房
          </button>
        </div>
      </header>
      <div className="wrap restaurant open chef">
        <main className="guest">
          <section className="panel chef-summary">
            <div className="line">
              <h2>{m.title}</h2>
              <button className="link" onClick={() => showOrders(true)}>
                查看点单
                <ChevronRight size={16} />
              </button>
            </div>
            <small>
              {when(m.starts)} · {partySize(m.guests)}
            </small>
            <p>
              {m.orders.length} 份点单 · 点了 {counts.length} 道菜
              {notes.length ? ' · ' + notes.length + ' 条留言' : ''}
            </p>
            {changed && (
              <p role="alert">
                点单有更新{' '}
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => reload()}
                >
                  刷新点单
                </button>
              </p>
            )}
            <MealNotes info={info} />
            {counts.length > 0 && (
              <div className="chips">
                {counts.map((c) => (
                  <button
                    key={c.id}
                    className={
                      'pill' +
                      (info.byDish.get(c.id)?.conflicts.size
                        ? ' taste-diff'
                        : '')
                    }
                    onClick={() => edit(dishes.find((d) => d.id === c.id))}
                  >
                    {c.name} · {c.count} 单{' '}
                    {info.byDish.get(c.id)?.conflicts.size ? (
                      <Split size={14} />
                    ) : null}
                  </button>
                ))}
              </div>
            )}
            <small>
              {m.plan.length
                ? '已载入上次确认的菜单，调整后可重新保存。'
                : counts.length
                  ? '每道菜默认做一份，点菜品可改份数和口味。'
                  : '直接选菜，点菜品可改份数和口味。'}
            </small>
          </section>
          <DishBrowser
            chef
            filters={filters}
            categories={dash.categories}
            dishes={dishes}
            counts={counts}
            setCurrent={edit}
            warning={(d) => conflictLabel(info.byDish.get(d.id))}
            description={(d) => {
              const entries = info.byDish.get(d.id)?.requests || []
              return [
                !d.active ? '已下架' : '',
                entries.length
                  ? entries.map((x) => x.who).join('、') + ' 点过'
                  : '',
              ]
                .filter(Boolean)
                .join(' · ')
            }}
            selection={(id) => {
              const s = find(id)
              if (!s) return undefined
              const prefs = guestFlavors(info, id)
              return s.variants?.length
                ? s.variants.length + ' 种做法 · 共 ' + s.servings + ' 份'
                : flavor(s) ||
                    (info.byDish.get(id)?.conflicts.size
                      ? '点开可拆分做法'
                      : prefs
                        ? '客人选了 ' + prefs
                        : '已选 · 可改口味')
            }}
            renderAction={(d) => {
              const s = find(d.id)
              return s ? (
                <button
                  className="quick spec picked"
                  aria-label={'调整' + d.name}
                  onClick={() => edit(d)}
                >
                  {s.servings} 份 <Pencil size={13} />
                </button>
              ) : (
                <button
                  className="quick"
                  aria-label={'加入' + d.name}
                  onClick={() => change(d.id, { id: d.id, servings: 1 })}
                >
                  <Plus size={18} />
                </button>
              )
            }}
          />
        </main>
        <aside className="dock">
          <div className="side-cart">
            <h2>最终菜单</h2>
            {draft.length ? rows(true) : <small>从左边挑选菜品</small>}
          </div>
          <button className="basket" onClick={() => showReview(true)}>
            <ChefHat size={20} />
            <b aria-live="polite">
              {draft.length} 道 · {total} 份
            </b>
            <span className="spacer" />
            <span className="checkout-btn">
              核对菜单 <ArrowRight size={16} />
            </span>
          </button>
        </aside>
      </div>
      {orders && (
        <Sheet
          title={m.title + ' · ' + partySize(m.guests)}
          close={() => showOrders(false)}
        >
          <div className="body">
            <MealNotes info={info} />
            {!m.orders.length && <p>还没有人点菜。</p>}
            {m.orders.map((o) => (
              <OrderView key={o.id} r={o} />
            ))}
          </div>
          <footer>
            <button className="soft wide" onClick={() => showOrders(false)}>
              继续加菜
            </button>
          </footer>
        </Sheet>
      )}
      {current && (
        <ChefDish
          info={info}
          dish={current}
          item={find(current.id)}
          close={() => edit(undefined)}
          done={(value) => {
            change(current.id, value)
            edit(undefined)
          }}
        />
      )}
      {review && !current && (
        <Sheet
          title={'最终菜单 · ' + draft.length + ' 道 / ' + total + ' 份'}
          busy={busy}
          close={() => showReview(false)}
        >
          <div className="body" inert={busy}>
            <p>
              {m.title} · {partySize(m.guests)} · {m.orders.length} 份点单
            </p>
            <MealNotes info={info} all />
            {rows(false)}
            {!draft.length && <p>还没选菜，至少选一道再保存。</p>}
            {!!missed.length && (
              <div className="missed">
                <b>客人点过，未列入菜单</b>
                <div className="chips">
                  {missed.map((d) => (
                    <button
                      key={d.id}
                      className="soft"
                      onClick={() => change(d.id, { id: d.id, servings: 1 })}
                    >
                      <Plus size={14} />
                      {d.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {waiting > 0 && (
              <p role="alert">还有 {waiting} 人正在点菜。现在确认会同时截止点菜。</p>
            )}
            <p className="muted">
              确认后按份数生成采购清单，客人的原始点单会保留。
            </p>
          </div>
          <footer>
            {error && (
              <p role="alert">
                {error}{' '}
                <button
                  className="link"
                  onClick={async () => {
                    if (await reload()) {
                      showReview(false)
                      window.scrollTo(0, 0)
                      showOrders(true)
                    }
                  }}
                >
                  刷新点单
                </button>
              </p>
            )}
            <button
              className="soft"
              disabled={busy}
              onClick={() => showReview(false)}
            >
              继续加菜
            </button>
            <button
              className="primary grow"
              disabled={
                busy ||
                changed ||
                !draft.length ||
                (!dirty && !!m.plan.length && !m.opened)
              }
              onClick={() =>
                save('plan/' + m.id + '?revision=' + m.revision, draft)
              }
            >
              {refreshing ? (
                <Progress>刷新点单中</Progress>
              ) : busy ? (
                <Progress>保存中</Progress>
              ) : m.opened ? (
                '截止点菜并确认菜单'
              ) : m.plan.length ? (
                '更新采购清单'
              ) : (
                '生成采购清单'
              )}
            </button>
          </footer>
        </Sheet>
      )}
    </>
  )
}
