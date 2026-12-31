import { ToastStack, useToasts, type Announce } from './Toasts'
import { InviteActions, OrderHistory } from './OrderHistory'
import { published } from './endpoints'
import { loadAliasPrefixes } from './aliasPrefixes'
import { createRoot } from 'react-dom/client'
import {
  memo,
  useCallback,
  lazy,
  Suspense,
  useEffect,
  useState,
  useRef,
} from 'react'
import {
  BookOpen,
  Check,
  ChefHat,
  ReceiptText,
  ConciergeBell,
  Link2,
  CookingPot,
  ArrowRight,
  Pencil,
  Trash2,
  Plus,
  Search,
  ShoppingBag,
  Shuffle,
  Users,
} from 'lucide-react'
import {
  api,
  when,
  partySize,
  copy,
  DishDiners,
  Sheet,
  type Dish,
  type Message,
} from './shared'
import { Panda, Art } from './Art'
import { Progress, PageStatus } from './Feedback'
import { DishBrowser, DishOptions, useDishFilters } from './DishBrowser'
import {
  aliasLimit,
  guestAlias,
  randomGuestAlias,
  savedGuestAlias,
  rememberGuestAlias,
  guestCart,
  proof,
  labels,
  loadReceipts,
  saveReceipts,
  withReceipt,
  type Pick,
} from './guestOrders'
import { useMenuSurprises } from './surprises/useMenuSurprises'
import { useGuestMenu } from './useGuestMenu'
import './style.css'
import './catalog.css'
import { ThemeAvatar, SkinProvider, useSkin } from './Skin'
import './skins.css'
import { useCollaboration, homeEditor } from './useCollaboration'
import './table.css'

const GuestCatalog = memo(DishBrowser)
const Admin = lazy(() =>
  import('./Admin').catch(() => ({
    default: () => (
      <PageStatus
        label="正在打开厨房"
        error="厨房页面加载失败，请检查网络后重试。"
        home
      />
    ),
  })),
)
const initialInvite = location.pathname.startsWith('/i/')
  ? location.pathname.slice(3)
  : ''
const cartStore = guestCart(initialInvite)

function useMinutesLeft(end?: number | null) {
  const [, tick] = useState(0)
  const left = end ? end * 1000 - Date.now() : Infinity
  useEffect(() => {
    if (!end) return
    const refresh = () => tick((n) => n + 1)
    const timer = left > 0 ? window.setTimeout(
      refresh, Math.min(86400000, left > 7200000 ? left - 7200000 : (left % 60000 || 60000)),
    ) : undefined
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [end, left])
  return Math.max(0, Math.ceil(left / 60000))
}

function hasRequired(d: Dish) {
  return d.options.some((o) => o.required)
}
function shortAnswers(item: Pick) {
  return Object.entries(item.answers)
    .filter(([, v]) => v.length)
    .map(([k, v]) => (k === '备注' ? v[0] : v.join('·')))
    .join(' · ')
}

function App() {
  const { toasts, say, announce } = useToasts()
  return (
    <SkinProvider say={say}>
      {location.pathname === '/admin' ? (
        <Suspense fallback={<p className="empty">正在打开厨房…</p>}>
          <Admin say={say} />
        </Suspense>
      ) : (
        <Menu say={say} announce={announce} />
      )}
      <ToastStack items={toasts} />
    </SkinProvider>
  )
}

function OrderEmpty({
  history = false,
  onBrowse,
}: {
  history?: boolean
  onBrowse?: () => void
}) {
  const Icon = history ? ReceiptText : ConciergeBell
  return (
    <div className="order-empty">
      <div className="order-mark" aria-hidden="true">
        <Icon size={28} strokeWidth={1.25} />
      </div>
      <h3>{history ? '还没有点菜记录' : '今天想吃点什么？'}</h3>
      {history && <p>记录只保存在这个浏览器里。</p>}
      {onBrowse && (
        <button type="button" onClick={onBrowse}>
          {history ? '看看菜单' : '去选菜'}{' '}
          <ArrowRight size={14} strokeWidth={1.5} />
        </button>
      )}
    </div>
  )
}

// Keep native link navigation, including opening the kitchen in another tab.
function KitchenLink() {
  const [opening, setOpening] = useState(false)
  useEffect(() => {
    if (!opening) return
    const reset = () => setOpening(false)
    const timer = window.setTimeout(reset, 15000)
    window.addEventListener('pageshow', reset)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pageshow', reset)
    }
  }, [opening])
  return (
    <a
      href="/admin"
      title="厨房管理"
      aria-label={opening ? '正在打开厨房' : '厨房管理'}
      onClick={(e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey)
          setOpening(true)
      }}
    >
      {opening ? <Progress /> : <ChefHat size={18} />}
      <span>厨房</span>
    </a>
  )
}

function SelectionCount({
  count,
  skin,
}: {
  count: number
  skin: ReturnType<typeof useSkin>
}) {
  if (skin === 'classic') return <>已选 {count} 道菜</>
  const step = skin === 'draft' ? 1 : 2
  const ticks = skin === 'draft' ? 8 : 14
  const filled = Math.min(ticks, count * step)
  return (
    <>
      <span>
        已选 <em>{String(count).padStart(2, '0')}</em> 道
      </span>
      <span className="count-ticks" aria-hidden="true">
        {Array.from({ length: ticks }, (_, i) => (
          <i
            key={i}
            className={
              i >= filled ? undefined : i >= filled - step ? 'tip' : 'lit'
            }
          />
        ))}
      </span>
    </>
  )
}

function Menu({ say, announce }: { say: Message; announce: Announce }) {
  const [tab, setTab] = useState(0)
  const { data, error, retry, quote, rollQuote, enterTable } =
    useGuestMenu(initialInvite)
  const invite = data?.meal?.token ?? initialInvite
  useEffect(() => {
    if (published) {
      // A shared homepage response must never carry a visitor cookie.
      void api('visit', {}).catch(() => {})
    }
  }, [])
  const header = useRef<HTMLElement>(null)
  const restaurant = useRef<HTMLDivElement>(null)
  const ready = !!data
  useEffect(() => {
    const bar = header.current
    if (!bar) return
    const observer = new ResizeObserver(() => {
      restaurant.current?.style.setProperty('--head', bar.offsetHeight + 'px')
    })
    observer.observe(bar)
    return () => observer.disconnect()
  }, [ready])
  const filters = useDishFilters()
  const { setCat, setSearch } = filters
  const [current, setCurrent] = useState<Dish>()
  const [checkout, setCheckout] = useState(false)
  const [draft, setDraft] = useState(cartStore.read)
  function importCart() {
    if (!invite || !mine || !draft.items.length) return
    const ids = new Set(cart.map((item) => item.id))
    change({
      items: [...cart, ...draft.items.filter((item) => !ids.has(item.id))],
    })
    setDraft(cartStore.replace([]))
  }
  const [removed, setRemoved] = useState<{ pick: Pick; index: number }>()
  const cartTimer = useRef(0)
  useEffect(() => () => clearTimeout(cartTimer.current), [])
  const [orders, setOrders] = useState(loadReceipts)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [success, setSuccess] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const skin = useSkin()
  const [rankFilter, setRankFilter] = useState(0)
  const [opening, setOpening] = useState(false)
  const [alias, setAlias] = useState<string>()
  const [prefixes, setPrefixes] = useState<string[]>()
  useEffect(() => {
    if (!checkout || !data) return
    if (!prefixes) void loadAliasPrefixes().then(setPrefixes)
    else if (!invite && alias === undefined)
      setAlias(guestAlias(data.dishes, prefixes))
  }, [checkout, data, prefixes, alias])
  const [finishing, setFinishing] = useState(false)
  const live = useCollaboration(
    invite,
    data?.dishes,
    !!data?.meal && tab !== 2,
    tab !== 0 || !!current || checkout || success || confirmLeave,
    announce,
  )
  const { mine, table, selection: personal, change } = live
  const cart = invite ? personal?.items || [] : draft.items
  const synced = !!mine?.ready && !live.saving && !live.conflict
  useEffect(() => {
    if (!mine?.order || !data?.meal || live.saving) return
    const next = withReceipt(
      loadReceipts(),
      { id: mine.order, token: invite, title: data.meal.title },
      { ...mine, name: mine.alias },
      data.dishes,
    )
    setOrders(next)
    saveReceipts(next)
  }, [mine])
  useEffect(() => {
    if (!finishing) return
    if (live.error) setFinishing(false)
    else if (synced) {
      setFinishing(false)
      setCheckout(false)
      say('已点好，还可以继续加菜')
    }
  }, [finishing, synced, live.error])
  const tossed = useMenuSurprises(
    ready &&
      tab === 0 &&
      !current &&
      !checkout &&
      !confirmLeave &&
      !success &&
      !(skin === 'classic' && filters.searching),
    skin,
    live.stomp,
  )
  // Keep the catalogue stable while typing in the checkout form.
  const updateCart = useCallback(
    (next: Pick[]) => {
      if (invite) change({ items: next })
      else setDraft(cartStore.replace(next))
      setProblem('')
    },
    [change, invite],
  )
  const selection = useCallback(
    (id: number) => {
      const pick = cart.find((item) => item.id === id)
      return pick ? shortAnswers(pick) || '默认口味 · 可改' : undefined
    },
    [cart],
  )
  const remaining = useMinutesLeft((table?.meal ?? data?.meal)?.expiresAt)
  const canOrder = invite
    ? remaining > 0 && !!(table?.meal ?? data?.meal)?.opened && !!mine
    : !!data
  const renderAction = useCallback(
    (d: Dish, follow = false) => {
      if (!canOrder || live.conflict) return null
      const picked = cart.some((item) => item.id === d.id)
      const label = picked
        ? '已选'
        : hasRequired(d)
          ? '选口味'
          : follow
            ? '我也要'
            : '加入'
      return (
        <button
          type="button"
          className={
            'quick' + (picked ? ' picked' : '') + (label ? ' spec' : '')
          }
          aria-label={
            picked
              ? '修改' + d.name + '口味'
              : label === '加入'
                ? '加入' + d.name
                : d.name + '，' + label
          }
          onClick={() => {
            if (picked || hasRequired(d)) return setCurrent(d)
            setRemoved(undefined)
            updateCart([...cart, { id: d.id, answers: {} }])
          }}
        >
          {picked ? <Check size={13} /> : <Plus size={13} />}
          <span>{label}</span>
        </button>
      )
    },
    [canOrder, cart, updateCart, live.conflict],
  )
  function remove(id: number) {
    const index = cart.findIndex((x) => x.id === id)
    if (index < 0) return
    setRemoved({ pick: cart[index], index })
    clearTimeout(cartTimer.current)
    cartTimer.current = window.setTimeout(() => setRemoved(undefined), 6500)
    updateCart(cart.filter((x) => x.id !== id))
  }
  function go(n: number) {
    setTab(n)
    window.scrollTo(0, 0)
  }

  if (live.removed)
    return <PageStatus label="饭局已结束" error="这桌已失效，请向主人索取新链接" home />
  if (!data)
    return (
      <PageStatus
        label="正在加载菜单"
        error={error}
        retry={retry}
        home={!!invite}
      />
    )

  const { dishes, categories } = data
  const currentMeal = table ? { ...table.meal, token: invite } : data.meal
  const meal = currentMeal && !remaining ? { ...currentMeal, opened: false } : currentMeal
  const counts = table?.counts ?? data.counts
  const total = table?.participants ?? data.participants ?? data.total
  const visible = counts.filter(
    (c) =>
      !rankFilter || cart.some((x) => x.id === c.id) === (rankFilter === 1),
  )
  const waitingForSync = live.saving && !live.error && !live.slow
  const share = (
    <button
      type="button"
      className="link"
      onClick={() =>
        copy(location.origin + '/i/' + invite, () => say('邀请链接已复制'))
      }
    >
      <Link2 size={14} />
      邀请
    </button>
  )
  const status = invite && (live.error || live.slow || !mine) && (
    <div className="table-status" role="status">
      {live.error ? (
        <>
          {live.error}{' '}
          {!live.cooling && (
            <button className="link" onClick={live.reconnect}>
              {live.conflict ? '读取最新' : '重试'}
            </button>
          )}
        </>
      ) : (
        <Progress>{mine ? '正在同步' : '正在加入饭局'}</Progress>
      )}
    </div>
  )
  const selected = (id: number) => cart.find((x) => x.id === id)
  const dish = (id: number) => dishes.find((x) => x.id === id)
  const undo = removed && canOrder && (
    <div className="undo" role="status">
      已移除{dish(removed.pick.id)?.name}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          const next = [...cart]
          next.splice(removed.index, 0, removed.pick)
          updateCart(next)
          setRemoved(undefined)
        }}
      >
        撤销
      </button>
    </div>
  )
  async function submit(together = false) {
    if (busy || !canOrder || (!cart.length && !together)) return
    if (meal) {
      if (synced && (!alias?.trim() || alias.trim() === personal?.alias))
        return setCheckout(false)
      if (live.error) return
      setFinishing(true)
      change({ ready: true, ...(alias?.trim() ? { alias: alias.trim() } : {}) })
      setAlias(undefined)
      return
    }
    setOpening(together)
    setBusy(true)
    setProblem('')
    try {
      let editor
      try {
        editor = homeEditor(draft.proof)
      } catch {
        if (together) throw Error('请先允许浏览器保存本机数据，再邀请朋友')
        editor = proof()
      }
      const name =
        alias?.trim() ||
        savedGuestAlias() ||
        guestAlias(dishes, await loadAliasPrefixes())
      rememberGuestAlias(name)
      const order = { ...draft, name, note, editor }
      if (together) cartStore.persistProof(draft.proof)
      const result = together
        ? await api<{ id: number; token: string; title: string }>(
            'tables',
            order,
          )
        : await cartStore.submit(api, meal, order)
      const savedEditor = live.adoptEditor(result.token, editor)
      const next = withReceipt(orders, result, order, dishes)
      setOrders(next)
      const savedHistory = saveReceipts(next)
      if (!savedEditor) say('浏览器无法保存身份，刷新后可能无法修改本单')
      else if (!savedHistory) say('已提交，浏览器不允许保存本机记录')
      updateCart([])
      setAlias(undefined)
      setNote('')
      setCheckout(false)
      enterTable(result)
      setSuccess(true)
      setRemoved(undefined)
      setSearch('')
      setCat(0)
      filters.setFacet({ kind: 'all' })
      filters.setSearching(false)
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const openTogether = (
    <button
      className="soft wide start-table"
      type="button"
      disabled={busy}
      onClick={() => submit(true)}
    >
      {busy && opening ? (
        <Progress>正在开桌</Progress>
      ) : (
        <>
          <Users size={15} />
          邀请朋友一起点
        </>
      )}
    </button>
  )
  const mealInfo =
    meal &&
    [
      !meal.opened ? '已截止' : remaining <= 120 && `剩余 ${remaining} 分钟`,
      meal.title,
      meal.starts && when(meal.starts),
      meal.guests ? partySize(meal.guests) : '',
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <>
      <header className="menu-header" ref={header}>
        <div className="masthead">
          <ThemeAvatar />
          <button
            className="wordmark"
            aria-label="熊猫大酒楼，返回全部菜品"
            onClick={() => {
              go(0)
              setCat(0)
              filters.setFacet({ kind: 'all' })
              setSearch('')
              filters.setSearching(false)
            }}
          >
            熊猫大酒楼
          </button>
          <nav aria-label="主导航">
            {tab !== 0 ? (
              <button aria-label="菜单" title="菜单" onClick={() => go(0)}>
                <BookOpen size={17} />
              </button>
            ) : (
              skin === 'classic' && (
                <button
                  aria-label="搜索菜品"
                  aria-expanded={filters.searching}
                  onClick={() => {
                    if (filters.searching) setSearch('')
                    filters.setSearching(!filters.searching)
                    window.scrollTo(0, 0)
                  }}
                >
                  <Search size={17} />
                </button>
              )
            )}
            {meal && (
              <button
                className="table-tab"
                aria-label="大家想吃"
                aria-description={`${total} 人参与`}
                title={`大家想吃 · ${total} 人参与`}
                aria-pressed={tab === 1}
                onClick={() => go(1)}
              >
                <Users size={18} />
                {total > 0 && (
                  <span aria-hidden="true">{total > 99 ? '99+' : total}</span>
                )}
              </button>
            )}
            <button
              aria-label="订单"
              title="订单"
              aria-pressed={tab === 2}
              onClick={() => go(2)}
            >
              <ReceiptText size={17} />
            </button>
            <KitchenLink />
          </nav>
        </div>
        {tab === 0 && (
          <div className="menu-info menu-quote">
            <span className="quote-slot" aria-live="polite">
              {quote}
            </span>
            <button onClick={rollQuote}>换一句</button>
          </div>
        )}
      </header>
      {meal && (
        <div className="menu-info meal-info">
          <i className={meal.opened ? 'live-dot' : 'live-dot closed'} />
          <span>{mealInfo}</span>
          <div className="meal-links">
            {meal.opened && share}
            <button
              type="button"
              className="link"
              aria-haspopup="dialog"
              onClick={() => setConfirmLeave(true)}
            >
              退出饭局
            </button>
          </div>
        </div>
      )}
      {meal && confirmLeave && (
        <Sheet title="退出饭局？" busy={busy} close={() => setConfirmLeave(false)}>
          <div className="body">
            已同步的菜和留言会保留。重新打开邀请链接就能回到这桌。
            {live.saving && !waitingForSync && (
              <p role="alert">还有修改未同步，退出后请重新进入饭局确认。</p>
            )}
          </div>
          <footer>
            <button
              className="soft"
              disabled={busy}
              onClick={() => setConfirmLeave(false)}
            >
              取消
            </button>
            <button
              className="primary grow"
              disabled={busy || waitingForSync}
              onClick={() => {
                setBusy(true)
                void live.leave()
              }}
            >
              {busy || waitingForSync ? (
                <Progress>{busy ? '正在退出' : '正在同步'}</Progress>
              ) : (
                '退出并回到首页'
              )}
            </button>
          </footer>
        </Sheet>
      )}

      <div
        ref={restaurant}
        className={'wrap restaurant' + (canOrder && tab !== 2 ? ' open' : '')}
      >
        <main className="guest">
          {tab !== 2 && !mine && meal?.opened && status}
          {meal && !meal.opened && live.saving && (
            <p className="table-status" role="alert">
              点菜已截止，最后的改动可能未同步，请联系大厨确认。
            </p>
          )}

          {tab === 0 &&
            invite &&
            canOrder &&
            !live.conflict &&
            !!draft.items.length && (
              <p className="table-status">
                本机有旧版未提交的选择。{' '}
                <button className="link" onClick={importCart}>
                  合并到本桌
                </button>
              </p>
            )}
          {tab === 0 && (
            <GuestCatalog
              tossed={tossed}
              categories={categories}
              dishes={dishes}
              counts={counts}
              filters={filters}
              renderAction={renderAction}
              setCurrent={setCurrent}
              selection={selection}
            />
          )}
          {tab === 1 && meal && (
            <section className="panel panel-tab">
              <div className="line">
                <h2>
                  大家想吃{' '}
                  <small>
                    {total} 人参与 · {table?.ready ?? data.ready ?? data.total} 人点好 ·{' '}
                    {counts.length} 道菜
                  </small>
                </h2>
              </div>
              <p className="muted">
                {meal.opened
                  ? '昵称对同桌和大厨可见，口味和留言仅大厨可见。'
                  : '点菜已截止，以下是大家选过的菜。'}
              </p>
              <div className="chips table-filters">
                {['全部', '我选的', '还没选的'].map((text, i) => (
                  <button
                    key={text}
                    aria-pressed={rankFilter === i}
                    onClick={() => setRankFilter(i)}
                  >
                    {text}
                  </button>
                ))}
              </div>
              <div className="rank-list">
                {visible.map((c) => {
                  const i = counts.indexOf(c)
                  const target = dish(c.id)
                  return (
                    <div className="rank-row" key={c.id}>
                      <strong className={'rank-num' + (i < 3 ? ' leader' : '')}>
                        {String(i + 1).padStart(2, '0')}
                      </strong>
                      <button
                        className="editline"
                        disabled={!target}
                        onClick={() => setCurrent(target)}
                      >
                        <span className="mini">
                          <Art {...target} preview={240} />
                        </span>
                        <span className="rank-copy">
                          <b>{c.name}</b>
                          <small>{c.count} 人想吃</small>
                        </span>
                      </button>
                      {target && renderAction(target, true)}
                      <DishDiners names={c.aliases} />
                    </div>
                  )
                })}
              </div>
              {!!counts.length && !visible.length && (
                <p className="muted">暂无符合条件的菜品</p>
              )}
              {!counts.length && (
                <div className="empty">
                  <CookingPot />
                  {meal.opened ? '还没有人点菜，来选第一道吧' : '暂无点菜记录'}
                </div>
              )}
              <button type="button" className="soft" onClick={() => go(0)}>
                回菜单看看
              </button>
            </section>
          )}

          {tab === 2 && (
            <section className="panel-tab">
              <div className="line">
                <h2>我的点菜记录</h2>
              </div>
              {!!orders.length && (
                <p className="muted">
                  记录仅保存在此浏览器，换设备后无法查看。
                </p>
              )}
              {!!orders.length && <OrderHistory orders={orders} say={say} />}
              {!!orders.length && (
                <button
                  type="button"
                  className="clear-records"
                  onClick={() => {
                    if (
                      confirm(
                        '只清空本浏览器的记录，不取消已提交的订单。确定吗？',
                      )
                    ) {
                      saveReceipts([])
                      setOrders([])
                    }
                  }}
                >
                  清空本机记录
                </button>
              )}
              {!orders.length && <OrderEmpty history onBrowse={() => go(0)} />}
            </section>
          )}
        </main>

        {canOrder && tab !== 2 && (
          <aside className={'dock' + (cart.length ? ' filled' : '')}>
            {!current && !checkout && (status || undo)}
            <div className="side-cart" inert={live.conflict}>
              <h2>
                <ShoppingBag size={19} />
                我的点菜单 <small>{cart.length} 道</small>
              </h2>
              {!cart.length && <OrderEmpty />}
              {cart.map((x) => (
                <div key={x.id} className="row">
                  <button
                    className="editline"
                    onClick={() => setCurrent(dish(x.id))}
                    disabled={!dish(x.id)}
                  >
                    <span>
                      {dish(x.id)?.name || '已下架'}
                      <small>{shortAnswers(x) || '默认口味'}</small>
                    </span>
                  </button>
                  <button
                    className="icon"
                    aria-label={'移除' + dish(x.id)?.name}
                    onClick={() => remove(x.id)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
            <button
              className="basket"
              onClick={() => {
                setAlias(meal ? undefined : savedGuestAlias())
                setCheckout(true)
              }}
            >
              <b aria-live="polite">
                {synced ? (
                  <span>已点好 · {cart.length} 道</span>
                ) : (
                  <SelectionCount count={cart.length} skin={skin} />
                )}
              </b>
              <span className="spacer" />
              <span className="checkout-btn">
                {skin === 'draft' && (
                  <svg
                    className="review-target"
                    viewBox="0 0 18 18"
                    aria-hidden="true"
                  >
                    <circle
                      cx="9"
                      cy="9"
                      r="5.2"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.15"
                    />
                    <path d="M9 2v14M2 9h14" stroke="currentColor" />
                    <circle cx="9" cy="9" r="1.7" fill="#d93b32" />
                  </svg>
                )}
                {skin === 'draft'
                  ? '核对菜单'
                  : skin === 'pop'
                    ? '查看菜单'
                    : '查看点菜单'}{' '}
                <ArrowRight size={15} />
              </span>
            </button>
          </aside>
        )}
      </div>

      {current && (
        <Customize
          dish={current}
          item={selected(current.id)}
          enabled={canOrder && !live.conflict}
          close={() => setCurrent(undefined)}
          done={(v) => {
            if (v) {
              setRemoved(undefined)
              updateCart(
                selected(v.id)
                  ? cart.map((x) => (x.id === v.id ? v : x))
                  : [...cart, v],
              )
            } else remove(current.id)
            setCurrent(undefined)
          }}
        />
      )}

      {checkout && !current && (
        <Sheet
          title="我的点菜单"
          busy={busy || finishing}
          close={() => setCheckout(false)}
        >
          {!!meal && !canOrder && <p className="table-status">已截止点菜</p>}
          {canOrder && status}
          {undo}
          <div
            className="body checkout-body"
            inert={busy || finishing || !canOrder || live.conflict}
          >
            {!cart.length && (
              <OrderEmpty
                onBrowse={() => {
                  setCheckout(false)
                  go(0)
                }}
              />
            )}
            {cart.map((x) => (
              <div className="row" key={x.id}>
                <button
                  type="button"
                  className="editline"
                  disabled={busy || !dish(x.id)}
                  onClick={() => setCurrent(dish(x.id))}
                >
                  <div className="mini">
                    <Art {...dish(x.id)} preview={240} />
                  </div>
                  <div>
                    <b>{dish(x.id)?.name || '该菜已下架，请移除'}</b>
                    <small>{labels(x).join(' · ') || '默认口味'}</small>
                  </div>
                  {dish(x.id) && (
                    <span className="change-flavor">
                      <Pencil size={13} />
                      改口味
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="remove-item"
                  aria-label={'移除' + dish(x.id)?.name}
                  onClick={() => remove(x.id)}
                >
                  移除
                </button>
              </div>
            ))}
            <div className="guest-alias">
              <div className="alias-heading">
                <label htmlFor="guest-name">
                  我的昵称 <small>同桌和大厨可见</small>
                </label>
                <button
                  type="button"
                  className="link"
                  disabled={!prefixes || (!!meal && !personal)}
                  onClick={() => {
                    if (!prefixes) return
                    const current =
                      alias?.trim() ||
                      personal?.alias ||
                      savedGuestAlias() ||
                      ''
                    const next = randomGuestAlias(dishes, prefixes, current)
                    if (!meal) rememberGuestAlias(next)
                    setAlias(next)
                  }}
                >
                  <Shuffle size={13} /> 换一个
                </button>
              </div>
              <input
                id="guest-name"
                placeholder={!prefixes && !meal ? '正在生成昵称…' : '你的昵称'}
                disabled={busy || (!!meal && !personal)}
                maxLength={aliasLimit}
                value={alias ?? personal?.alias ?? ''}
                onChange={(e) => setAlias(e.target.value)}
                onBlur={() => {
                  if (meal) return
                  const name = alias?.trim()
                  if (name) rememberGuestAlias(name)
                  setAlias(name || savedGuestAlias())
                }}
              />
              {meal && !cart.length && alias?.trim() && alias.trim() !== personal?.alias && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    change({ alias: alias.trim() })
                    setAlias(undefined)
                  }}
                >
                  保存昵称
                </button>
              )}
            </div>
            {!!cart.length && (
              <label>
                给大厨留言 <small>选填</small>
                <textarea
                  rows={2}
                  placeholder="有什么忌口或偏好，告诉大厨吧"
                  disabled={busy}
                  maxLength={300}
                  value={meal ? personal?.note || '' : note}
                  onChange={(e) =>
                    meal
                      ? change({ note: e.target.value })
                      : setNote(e.target.value)
                  }
                />
              </label>
            )}
            {!meal && !!cart.length && (
              <p className="muted">
                提交后自动进入新饭局，可继续加菜或邀请朋友。
              </p>
            )}
            {problem && <p role="alert">{problem}</p>}
          </div>
          {(!meal || !!cart.length) && (
            <footer className="table-actions">
              {!meal && openTogether}
              {!!cart.length && (
                <button
                  type="button"
                  className="primary wide"
                  disabled={busy || !canOrder || finishing || !!live.error}
                  onClick={() => submit()}
                >
                  {meal && canOrder ? (
                    finishing ? (
                      <Progress>正在确认</Progress>
                    ) : synced &&
                      (!alias?.trim() || alias.trim() === personal?.alias) ? (
                      '已点好 · 返回菜单'
                    ) : (
                      '我点好了'
                    )
                  ) : busy && !opening ? (
                    <Progress>正在提交点菜单</Progress>
                  ) : canOrder ? (
                    `提交给熊猫大厨（${cart.length} 道菜）`
                  ) : (
                    '已截止点菜'
                  )}
                </button>
              )}
            </footer>
          )}
        </Sheet>
      )}

      {success && meal && (
        <Sheet
          title={opening ? '邀请朋友' : '点菜成功'}
          close={() => setSuccess(false)}
        >
          <div className="empty">
            <span className="panda-frame lg">
              <Panda wink />
            </span>
            <h2>已进入新饭局</h2>
            <p>
              {meal.title}
              <br />
              接下来点的菜，同桌的朋友都能看到。
            </p>
            <InviteActions
              token={invite}
              say={say}
              onContinue={() => setSuccess(false)}
            />
            <button
              type="button"
              className="link"
              onClick={() => {
                setSuccess(false)
                go(2)
              }}
            >
              查看点菜记录
            </button>
          </div>
        </Sheet>
      )}
    </>
  )
}

function Customize({
  dish: d,
  item,
  close,
  done,
  enabled,
}: {
  dish: Dish
  item?: Pick
  close: () => void
  done: (p?: Pick) => void
  enabled: boolean
}) {
  const [answers, set] = useState(item?.answers || {})
  const incomplete = d.options.find(
    (o) => o.required && !answers[o.name]?.some((v) => v.trim()),
  )
  return (
    <Sheet
      title={d.name}
      thumbnail={<Art {...d} preview={240} />}
      fullImage={<Art {...d} />}
      subtitle={d.intro}
      close={close}
      dirty={JSON.stringify(answers) !== JSON.stringify(item?.answers || {})}
    >
      <div className="body customize-body">
        {!!d.ingredients.length && (
          <small>
            主要食材 · {d.ingredients.map((i) => i.name).join('、')}
          </small>
        )}
        {enabled && <DishOptions dish={d} answers={answers} set={set} />}
      </div>
      {enabled && (
        <footer>
          {item && (
            <button type="button" className="soft" onClick={() => done()}>
              移除
            </button>
          )}
          <button
            type="button"
            className="primary grow"
            disabled={!!incomplete}
            onClick={() => done({ id: d.id, answers })}
          >
            {incomplete
              ? (incomplete.kind === 'text' ? '请填写' : '请选择') +
                incomplete.name
              : item
                ? '保存修改'
                : '加入点菜单'}
          </button>
        </footer>
      )}
    </Sheet>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
