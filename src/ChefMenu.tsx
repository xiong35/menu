import { useState } from 'react'
import {
  Pencil,
  Plus,
  Minus,
  Split,
  TriangleAlert,
} from 'lucide-react'
import { dishReview } from './liveMenu'
import { Art } from './Art'
import { DishAction, DishBrowser, DishOptions, useDishFilters } from './DishBrowser'
import {
  Sheet,
  type Party,
  type Serving,
  type Preparation,
  type Dashboard,
  type Dish,
} from './shared'
import {
  allergyWords,
  conflictLabel,
  suggestSplit,
  flavor,
  portions,
  type MealInfo,
} from './mealPreferences'
import './chef.css'

export function DishThumb({ dish }: { dish?: Dish }) {
  if (!dish || (!dish.art && !dish.url)) return null
  return <div className="kitchen-thumb" aria-hidden="true"><Art {...dish} preview={240} /></div>
}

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

export function MealNotes({
  info,
  all = false,
  alertsOnly = false,
  compact = false,
}: {
  info: MealInfo
  all?: boolean
  alertsOnly?: boolean
  compact?: boolean
}) {
  const alerts = info.reminders.filter((r) => r.allergy)
  const avoid = info.reminders.filter((r) => !r.allergy)
  const bySource = new Map<string, string[]>()
  if (compact) for (const reminder of avoid) {
    for (const source of reminder.sources) {
      const texts = bySource.get(source) ?? []
      texts.push(reminder.text)
      bySource.set(source, texts)
    }
  }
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
      {compact && avoid.length > 0 && (
        <details className="avoid-summary">
          <summary>
            <b>本桌忌口</b>
            <span>{avoid.map(r => r.text).join('、')}</span>
          </summary>
          {[...bySource].map(([source, texts]) => (
            <div key={source}><b>{source}</b><span>{texts.join('、')}</span></div>
          ))}
        </details>
      )}
      {!compact && !alertsOnly && avoid.length > 0 && (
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
        ingredients: prior?.ingredients ?? m.orders.flatMap(o => o.items).find(i => i.id === row.id)?.ingredients ?? [],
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
  meal,
  dish: d,
  info,
  item,
  close,
  busy,
  done,
}: {
  meal: Party
  dish: Dish
  info: MealInfo
  item?: Serving
  close: () => void
  busy: boolean
  done: (s?: Serving) => void
}) {
  const review = dishReview(meal, d.id)
  const [decision] = useState(review.decision)
  const [checked, acknowledge] = useState(review.guests)
  const conflict = decision !== review.decision
  const needsReview = checked !== review.guests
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
    <Sheet title={d.name} busy={busy} dirty={dirty} close={close}>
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
        <MealNotes info={info} all />
        {needsReview && !conflict && (
          <div role="alert" className="menu-changes">
            客人点单或留言有变，草稿已保留。请核对最新口味和忌口。
            {!requested && <p>当前无人点这道菜，保存后仍会加入菜单。</p>}
          </div>
        )}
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
      {conflict ? (
        <footer role="alert">其他设备已调整这道菜。请关闭后重新打开，核对最新做法。</footer>
      ) : needsReview ? (
        <footer>
          <button className="primary grow" disabled={busy} onClick={() => acknowledge(review.guests)}>
            已核对最新点单，继续编辑
          </button>
        </footer>
      ) : (
        <footer>
          {item && (
            <button className="soft" disabled={busy} onClick={() => done()}>
              {split ? '移除整道菜' : '移除'}
            </button>
          )}
          <button className="primary grow" disabled={busy} onClick={finish}>
            {item ? '保存修改' : '加入菜单'}
            {split ? ' · 共 ' + total + ' 份' : ''}
          </button>
        </footer>
      )}
    </Sheet>
  )
}

type EditMenu = (id: number, mode: 'set' | 'skip' | 'auto', serving?: Serving) => Promise<boolean>

export function ChefMenu({ meal, dash, menu, info, busy, change, changes }: {
  meal: Party
  dash: Dashboard
  menu: Party['plan']
  info: MealInfo
  busy: boolean
  change: EditMenu
  changes: Set<number>
}) {
  const filters = useDishFilters()
  const [adding, browse] = useState(false)
  const [current, edit] = useState<Dish>()
  const counts = choices(meal)
  const dishes = menuDishes(meal, dash, counts)
  const find = (id: number) => menu.find(s => s.id === id)
  const skipped = counts.filter(c => meal.excluded.includes(c.id))
  const edited = new Set(meal.plan.map(s => s.id))
  return (
    <>
      <div className="line menu-heading">
        <b className="grow">准备做 {menu.length} 道 · {portions(menu)} 份</b>
        <button className="soft" disabled={busy} onClick={() => browse(true)}><Plus size={16}/> 添加菜品</button>
      </div>
      <MealNotes info={info} all compact />
      {!menu.length && <p className="muted">客人点的菜会自动加入，也可以先添加菜品。</p>}
      {menu.map(item => {
        const { id, name, servings } = item
        const count = info.byDish.get(id)?.requests.length ?? 0
        const dish = dishes.find(d => d.id === id)!
        const warning = conflictLabel(info.byDish.get(id))
        const preferences = guestFlavors(info, id)
        return (
          <article className="menu-entry" key={id}>
            <div className="line">
              <button className="menu-name grow" disabled={busy} onClick={() => edit(dish)}>
                <DishThumb dish={dish} />
                <div className="grow">
                  <b>{name} <Pencil size={13}/></b>
                  <small>{count ? count + ' 人想吃' : item.requested ? '已无人点选' : '大厨加菜'}
                    {count && edited.has(id) ? ' · 已调整' : ''}
                    {changes.has(id) && ' · 点单有更新'}
                  </small>
                </div>
              </button>
              {item.variants?.length ?
                <button className="link" disabled={busy} onClick={() => edit(dish)}>{item.variants.length} 种做法 · {servings} 份</button> :
                <Stepper name={name} value={servings} min={busy ? servings : 0} max={busy ? servings : 99}
                  change={n => n ? change(id, 'set', { id, servings: n, answers: item.answers, note: item.note }) : change(id, 'skip')} />}
            </div>
            {warning && <div className="taste-warning">{warning}</div>}
            <RecipeLines item={item}/>
            <div className="line menu-tools">
              {preferences && <span className="grow">{preferences}</span>}
              {edited.has(id) && count > 0 && <button className="link" disabled={busy}
                onClick={() => change(id, 'auto')}>恢复自动</button>}
              <button className="link" disabled={busy} onClick={() => change(id, 'skip')}>{count ? '暂不做' : '移除'}</button>
            </div>
          </article>
        )
      })}
      {!!skipped.length && <details className="saved-orders" open={skipped.some(c => changes.has(c.id))}>
        <summary>暂不做 · {skipped.length} 道</summary>
        {skipped.map(c => <div className="line" key={c.id}>
          <span className="grow">{c.name} · {c.count} 人想吃{changes.has(c.id) && ' · 请重新核对'}</span>
          <button className="link" disabled={busy} onClick={() => change(c.id, 'auto')}>恢复自动</button>
        </div>)}
      </details>}
      {adding && <Sheet title="添加菜品" close={() => browse(false)}>
        <div className="body guest chef menu-picker">
          <DishBrowser chef filters={filters} categories={dash.categories} dishes={dishes}
            counts={counts} setCurrent={edit}
            selection={id => {
              const item = find(id)
              return item && item.servings + ' 份 · 可调整'
            }}
            description={d => d.active ? undefined : '已下架'}
            renderAction={d => {
              const picked = !!find(d.id)
              return <DishAction picked={picked} label={picked ? '已选' : '加入'}
                accessibleName={(picked ? '调整' : '添加') + d.name} onClick={() => edit(d)} />
            }} />
        </div>
      </Sheet>}
      {current && <ChefDish meal={meal} dish={current} info={info} item={find(current.id)} busy={busy}
        close={() => edit(undefined)} done={async value => {
          if (await change(current.id, value ? 'set' : 'skip', value)) edit(undefined)
        }} />}
    </>
  )
}
