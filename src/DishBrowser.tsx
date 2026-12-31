import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  PawPrint,
  Plus,
  Search,
  Star,
  X,
} from 'lucide-react'
import { Art } from './Art'
import { Sheet, type Dish, type Catalog } from './shared'
import { useSkin } from './Skin'

const padNumber = (n: number) => String(n).padStart(2, '0')
// Virtual categories use negative IDs. -1 is reserved for uncategorized dishes.
const recommended = { id: -2, name: '主厨推荐' }

function ingredients(dish: Dish) {
  return dish.ingredients
    .slice(0, 3)
    .map((item) => item.name)
    .join(' · ')
}

export function Categories({
  categories,
  cat,
  onChoose,
  counts,
}: {
  categories: Catalog['categories']
  cat: number
  onChoose: (id: number) => void
  counts?: Map<number, number>
}) {
  return (
    <div className="strip">
      {[{ id: 0, name: '全部' }, ...categories].map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={cat === c.id}
          onClick={(e) => {
            onChoose(c.id)
            e.currentTarget.scrollIntoView({
              block: 'nearest',
              inline: 'nearest',
            })
          }}
        >
          {c.name}
          {counts && <span> {counts.get(c.id) || 0}</span>}
        </button>
      ))}
    </div>
  )
}

type Facet = {
  kind: 'all' | 'picked' | 'spice' | 'special' | 'food'
  name?: string
}
function spicy(d: Dish) {
  return d.options.some((o) => o.name.includes('辣'))
}
function FilterPanel({
  quickSearch,
  hasOrders,
  dishes,
  search,
  facet,
  apply,
  close,
}: {
  quickSearch: boolean
  hasOrders: boolean
  dishes: Dish[]
  search: string
  facet: Facet
  apply: (q: string, f: Facet) => void
  close: () => void
}) {
  const [q, setQ] = useState(search)
  const [active, setActive] = useState(facet)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (quickSearch) input.current?.focus()
  }, [quickSearch])
  const foods = new Map<string, number>()
  for (const d of dishes)
    for (const i of d.ingredients)
      foods.set(i.name, (foods.get(i.name) ?? 0) + 1)
  const choices = [...foods.keys()].sort(
    (a, b) => foods.get(b)! - foods.get(a)!,
  )
  const chip = (f: Facet, title: string) => (
    <button
      type="button"
      key={f.kind + title}
      aria-pressed={f.kind === active.kind && f.name === active.name}
      onClick={() => setActive(f)}
    >
      {title}
    </button>
  )
  return (
    <Sheet title={quickSearch ? '搜索菜品' : '筛菜'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          apply(q, active)
        }}
      >
        <div className="body facets">
          <input
            ref={input}
            type="search"
            aria-label="搜菜名或食材"
            placeholder="搜菜名或食材"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="chips">
            {chip({ kind: 'all' }, '全部')}
            {chip({ kind: 'special' }, '招牌菜')}
            {hasOrders && chip({ kind: 'picked' }, '同桌已点')}
            {chip({ kind: 'spice' }, '辣度可选')}
          </div>
          <h3>按食材筛选</h3>
          <div className="chips">
            {choices.map((name) => chip({ kind: 'food', name }, name))}
          </div>
        </div>
        <footer>
          <button
            type="button"
            className="soft"
            onClick={() => apply('', { kind: 'all' })}
          >
            重置
          </button>
          <button type="submit" className="primary grow">
            查看菜品
          </button>
        </footer>
      </form>
    </Sheet>
  )
}

export function useDishFilters() {
  const [cat, setCat] = useState(0)
  const [search, setSearch] = useState('')
  const [searching, setSearching] = useState(false)
  const [facet, setFacet] = useState<Facet>({ kind: 'all' })
  return useMemo(
    () => ({
      cat,
      setCat,
      search,
      setSearch,
      searching,
      setSearching,
      facet,
      setFacet,
    }),
    [cat, search, searching, facet],
  )
}

// Scroll tracking lives in the index so scrolling doesn't re-render the cards.
function CategoryLinks({
  groups,
  catalog,
  cat,
  choose,
}: {
  groups: { id: number; name: string; items: Dish[] }[]
  catalog: RefObject<HTMLElement | null>
  cat: number
  choose: (id: number) => void
}) {
  const skin = useSkin()
  const grid = skin === 'pop'
  const first = groups.find((group) => group.items.length)?.id
  const [visible, setVisible] = useState(first)
  const target = useRef<number | null>(null)
  const active = grid ? cat : visible

  useEffect(() => {
    const root = catalog.current
    if (grid || !root) return
    const sections = Array.from(
      root.querySelectorAll<HTMLElement>('[data-category]'),
    )
    const nav = root.querySelector<HTMLElement>('.index-rail')!
    target.current = null
    const panel = root.closest<HTMLElement>('.menu-picker')
    const scroller = panel ?? window
    function sync() {
      const top = (panel?.getBoundingClientRect().top ?? 0) + parseFloat(getComputedStyle(nav).top) + 1
      const offset = panel?.scrollTop ?? window.scrollY
      const atEnd = offset + (panel?.clientHeight ?? window.innerHeight) >=
        (panel ?? document.documentElement).scrollHeight - 1
      let id = first
      if (offset > 0) {
        for (const section of sections) {
          const y = section.getBoundingClientRect().top
          if (y > top && !atEnd) break
          id = Number(section.dataset.category)
          // Several short sections may share the same maximum scroll position.
          if (atEnd && id === target.current && y >= top - 2) break
        }
      }
      setVisible(id)
    }
    const observer = new ResizeObserver(sync)
    observer.observe(root)
    observer.observe(nav)
    scroller.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
    }
  }, [catalog, groups, skin, grid, first])

  useEffect(() => {
    const nav = catalog.current?.querySelector<HTMLElement>('.index-rail')
    const current = nav?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!nav || !current) return
    if (grid) {
      const track = current.parentElement!
      if (track.scrollWidth > track.clientWidth)
        track.scrollLeft =
          current.offsetLeft - (track.clientWidth - current.offsetWidth) / 2
      return
    }
    const filter = nav.querySelector<HTMLElement>('.filter-launch')
    const bottom =
      current.offsetTop + current.offsetHeight + (filter?.offsetHeight ?? 0)
    if (current.offsetTop < nav.scrollTop) nav.scrollTop = current.offsetTop
    else if (bottom > nav.scrollTop + nav.clientHeight)
      nav.scrollTop = bottom - nav.clientHeight
  }, [catalog, active, skin, grid])

  function jump(id: number) {
    if (grid) return choose(id)
    const section = catalog.current?.querySelector<HTMLElement>(
      `[data-category="${id}"]`,
    )
    if (!section) return
    // Let the index follow the scroll. Only force the highlight when several
    // links lead to the same position and the browser won't fire a scroll event.
    const panel = section.closest<HTMLElement>('.menu-picker')
    const destination = section.getBoundingClientRect().top -
      (panel?.getBoundingClientRect().top ?? 0) -
      parseFloat(getComputedStyle(section).scrollMarginTop)
    const remaining = (panel ?? document.documentElement).scrollHeight -
      (panel?.clientHeight ?? window.innerHeight) - (panel?.scrollTop ?? window.scrollY)
    target.current = destination >= remaining - 1 ? id : null
    if (target.current && remaining <= 1) setVisible(id)
    section.scrollIntoView({
      block: 'start',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    })
  }

  function link(
    c: { id: number; name: string },
    index: number,
    count?: number,
  ) {
    return (
      <button
        type="button"
        key={c.id}
        className={c.id === recommended.id ? 'recommended-tab' : undefined}
        aria-pressed={c.id === active}
        disabled={!grid && !count}
        onClick={() => jump(c.id)}
      >
        {skin === 'classic' && <span>{padNumber(index)}</span>}
        {c.name}
        {count !== undefined && (skin === 'draft' || (grid && !index)) && (
          <span>{padNumber(count)}</span>
        )}
      </button>
    )
  }
  const categories = groups.map((group, i) =>
    link(group, i + 1, group.items.length),
  )
  if (!grid) return categories
  const total = groups.reduce((sum, group) => sum + group.items.length, 0)
  return (
    <div className="category-track">
      {link({ id: 0, name: '全部' }, 0, total)}
      {link(recommended, 1)}
      {categories}
    </div>
  )
}

export function DishAction({ picked, label, accessibleName, onClick }: {
  picked: boolean
  label: string
  accessibleName: string
  onClick: () => void
}) {
  return (
    <button type="button" className={'quick spec' + (picked ? ' picked' : '')}
      aria-label={accessibleName} onClick={onClick}>
      {picked ? <Check size={13} /> : <Plus size={13} />}
      <span>{label}</span>
    </button>
  )
}

export function DishBrowser({
  categories,
  dishes,
  counts,
  filters,
  selection,
  renderAction,
  setCurrent,
  description,
  warning,
  tossed,
  chef = false,
}: Catalog & {
  counts: { id: number; count: number }[]
  filters: ReturnType<typeof useDishFilters>
  selection: (id: number) => string | undefined
  renderAction: (dish: Dish) => ReactNode
  setCurrent: (dish: Dish) => void
  description?: (dish: Dish) => string | undefined
  warning?: (dish: Dish) => string
  tossed?: ReadonlySet<string>
  chef?: boolean
}) {
  const { cat, setCat, search, setSearch, searching, setSearching } = filters
  const skin = useSkin()
  const alt = skin !== 'classic'
  const { facet, setFacet } = filters
  const [filterOpen, setFilterOpen] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const catalog = useRef<HTMLElement>(null)
  const [slide, setSlide] = useState(0)
  const q = search.trim().toLowerCase()
  const orderCounts = useMemo(
    () => new Map(counts.map((item) => [item.id, item.count])),
    [counts],
  )
  const { featured, groups } = useMemo(() => {
    const featured = dishes.filter((d) => d.featured)
    const matches = dishes.filter((d) => {
      if (alt) {
        if (
          facet.kind === 'food' &&
          !d.ingredients.some((i) => i.name === facet.name)
        )
          return false
        if (facet.kind === 'special' && !d.featured) return false
        if (facet.kind === 'picked' && !orderCounts.get(d.id)) return false
        if (facet.kind === 'spice' && !spicy(d)) return false
      }
      return (
        !q ||
        [d.name, d.intro, ...d.ingredients.map((i) => i.name)]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
    })
    const groups = categories.map((c) => ({
      ...c,
      items: matches.filter((d) => d.category === c.id),
    }))
    const ungrouped = matches.filter(
      (d) => !categories.some((c) => c.id === d.category),
    )
    if (ungrouped.length)
      groups.push({ id: -1, name: '其他', items: ungrouped })
    return { featured, groups }
  }, [categories, dishes, alt, facet, orderCounts, q])
  const showingRecommended = skin === 'pop' && cat === recommended.id
  const sections = showingRecommended
    ? [
        {
          ...recommended,
          items: groups.flatMap((g) => g.items.filter((d) => d.featured)),
        },
      ].filter((g) => g.items.length)
    : groups.filter(
        (g) => g.items.length && (skin !== 'pop' || !cat || g.id === cat),
      )
  const picks = !alt && !chef && !q && featured.length > 0
  const quickSearch = skin === 'draft'
  const searchInPanel = quickSearch || skin === 'pop'
  const activeFilter = alt && (facet.kind !== 'all' || (searchInPanel && q))

  function choose(id: number) {
    setCat(id)
    setSlide(0)
    if (!id) rail.current?.scrollTo(0, 0)
    requestAnimationFrame(() => {
      if (!id && !chef && !q) window.scrollTo(0, 0)
      else catalog.current?.scrollIntoView({ block: 'start' })
    })
  }

  function move(direction: number) {
    const el = rail.current
    if (!el) return
    const card = el.children[1] as HTMLElement | undefined
    if (card)
      el.scrollBy({
        left:
          direction *
          (card.offsetLeft - (el.children[0] as HTMLElement).offsetLeft),
        behavior: 'smooth',
      })
  }

  function card(d: Dish, index: number, feature: boolean) {
    // Reuse the strip's 480px file when the same dish appears in the list.
    const large =
      feature ||
      skin === 'pop' ||
      (picks && d.featured) ||
      (skin === 'draft' && d === dishes[0] && d.featured)
    const first = feature ? index === 0 : !picks && d === sections[0]?.items[0]
    const photoKey = (feature ? 'featured:' : 'list:') + d.id
    const picked = selection(d.id)
    const count = orderCounts.get(d.id) || 0
    const alert = warning?.(d)
    const sub = ingredients(d)
    const selectedFlavor = skin !== 'pop' && picked
    const detail = description?.(d) || selectedFlavor || d.intro
    const footer = alt
      ? (skin === 'pop' && picked) || sub
      : feature ? picked || d.intro : undefined
    const tag = d.featured
      ? '主厨精选'
      : d.options.some((o) => o.name.includes('辣'))
        ? '辣度可选'
        : ''
    return (
      <article
        key={d.id}
        className={`${feature ? 'feat-card' : 'dish-row'}${picked ? ' picked' : ''}`}
      >
        <button
          className="dish-detail"
          aria-label={'查看' + d.name}
          aria-description={count ? count + ' 人想吃' : undefined}
          onClick={() => setCurrent(d)}
        />
        <div
          className={feature ? 'feat-art' : 'dish-thumb'}
          data-menu-photo={chef ? undefined : photoKey}
        >
          {tossed?.has(photoKey) ? (
            <PawPrint className="doupi-print" aria-hidden="true" />
          ) : (
            <Art
              {...d}
              preview={large ? 480 : 240}
              priority={first ? 'first' : 'nearby'}
            />
          )}
          {feature && (
            <span className="plate-number">{padNumber(index + 1)}</span>
          )}
          {skin === 'pop' && d.featured && !showingRecommended && (
            <span className="special-mark">招牌</span>
          )}
          {count > 0 && (
            <span className="plate-count" aria-hidden="true">
              {count}
            </span>
          )}
        </div>
        <div className="dish-body">
          <h3>
            <span>{d.name}</span>
            {skin === 'draft' && d.featured && (
              <span className="special-mark">招牌</span>
            )}
            {alt && spicy(d) && <span className="heat-mark">可选辣</span>}
          </h3>
          {alert && <div className="taste-warning">{alert}</div>}
          {!alt && sub && <div className="dish-meta">{sub}</div>}
          {!feature && detail && (
            <p
              className={
                selectedFlavor
                  ? 'dish-desc selected-flavor'
                  : 'dish-desc'
              }
            >
              {detail}
            </p>
          )}
          <div className="dish-foot">
            <span>{footer ?? tag}</span>
            {renderAction(d)}
          </div>
        </div>
      </article>
    )
  }

  return (
    <>
      {filterOpen && (
        <FilterPanel
          quickSearch={quickSearch}
          hasOrders={orderCounts.size > 0}
          dishes={dishes}
          search={search}
          facet={facet}
          close={() => setFilterOpen(false)}
          apply={(s, f) => {
            setFacet(f)
            setSearch(s)
            setSearching(false)
            setFilterOpen(false)
            choose(0)
          }}
        />
      )}
      {!searchInPanel && (chef || searching || search) && (
        <div className="catalog-search">
          <Search size={16} />
          <input
            type="search"
            placeholder="搜菜名或食材"
            aria-label="搜菜名或食材"
            autoFocus={!chef}
            value={search}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearch('')
                setSearching(false)
              }
            }}
            onChange={(e) => {
              setSearch(e.target.value)
              setCat(0)
              setSlide(0)
            }}
          />
          {(!chef || search) && (
            <button
              type="button"
              aria-label="关闭搜索"
              onClick={() => {
                setSearch('')
                setSearching(false)
              }}
            >
              <X size={17} />
            </button>
          )}
        </div>
      )}
      {picks && (
        <section className="featured-block" aria-label="主厨精选">
          <div className="selection-head">
            <h2>
              主厨精选
              <Star size="0.9em" fill="currentColor" aria-hidden="true" />
            </h2>
            <div className="selection-counter">
              <span>
                {padNumber(Math.min(slide + 1, featured.length))} —{' '}
                {padNumber(featured.length)}
              </span>
              {featured.length > 1 && (
                <div className="rail-controls">
                  <button
                    aria-label="上一道精选"
                    disabled={slide === 0}
                    onClick={() => move(-1)}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <button
                    aria-label="下一道精选"
                    disabled={slide >= featured.length - 1}
                    onClick={() => move(1)}
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              )}
            </div>
          </div>
          <div
            className="featured-strip"
            ref={rail}
            data-size={Math.min(featured.length, 4)}
            onScroll={(e) => {
              const el = e.currentTarget
              const overflow = el.scrollWidth - el.clientWidth
              if (overflow > 0)
                setSlide(
                  Math.round(
                    (el.scrollLeft / overflow) * (featured.length - 1),
                  ),
                )
            }}
          >
            {featured.map((d, i) => card(d, i, true))}
          </div>
        </section>
      )}
      <section ref={catalog} className="catalog" aria-label="菜品目录">
        <nav className="index-rail" aria-label="菜品分类">
          <CategoryLinks
            catalog={catalog}
            groups={groups}
            cat={cat}
            choose={choose}
          />
          {alt && (
            <button
              className="filter-launch"
              aria-label={quickSearch ? '搜索菜品' : '筛菜'}
              aria-haspopup="dialog"
              data-active={!!activeFilter}
              onClick={() => setFilterOpen(true)}
            >
              {skin === 'draft' ? (
                <span>
                  <Search size={13} />
                  搜索
                </span>
              ) : (
                <>
                  <Search size={14} />
                  筛菜
                  {activeFilter && (
                    <span>{Number(facet.kind !== 'all') + Number(!!q)}</span>
                  )}
                </>
              )}
            </button>
          )}
        </nav>
        <div className="menu-column">
          {activeFilter && (
            <button
              className="clear-filter"
              onClick={() => {
                setFacet({ kind: 'all' })
                setSearch('')
                choose(0)
              }}
            >
              {[
                searchInPanel && q,
                facet.name ||
                  {
                    special: '招牌菜',
                    picked: '同桌已点',
                    spice: '辣度可选',
                    all: '',
                    food: '',
                  }[facet.kind],
              ]
                .filter(Boolean)
                .join(' · ')}{' '}
              <X size={12} />
            </button>
          )}
          {sections.map((group) => (
            <section key={group.id} data-category={group.id}>
              <div className="cat-divider">
                {skin === 'draft' && (
                  <span>{padNumber(groups.indexOf(group) + 1)}</span>
                )}
                <h2>{group.name}</h2>
                <span>
                  {!alt && padNumber(groups.indexOf(group) + 1) + ' / '}
                  {padNumber(group.items.length)}
                </span>
              </div>
              <div className="dish-list">
                {group.items.map((d, i) => card(d, i, false))}
              </div>
            </section>
          ))}
          {!sections.length && (
            <div className="empty">
              {q ? '没有找到相关菜品' : '这个分类暂时没有菜品'}
              <button
                className="soft"
                onClick={() => {
                  setSearch('')
                  setFacet({ kind: 'all' })
                  choose(0)
                }}
              >
                查看全部菜品
              </button>
            </div>
          )}
        </div>
      </section>
    </>
  )
}

export function DishOptions({
  dish: d,
  answers,
  set,
  chef = false,
}: {
  dish: Dish
  answers: Record<string, string[]>
  set: (answers: Record<string, string[]>) => void
  chef?: boolean
}) {
  return d.options.map((o) => {
    if (chef && o.kind === 'text' && o.name === '备注') return null
    const v = answers[o.name] || []
    const change = (a: string[]) => set({ ...answers, [o.name]: a })
    return (
      <div className="option" key={o.name}>
        <b>{o.name}</b>{' '}
        <small>
          {o.kind === 'many' ? '多选' : o.kind === 'one' ? '单选' : ''}{' '}
          {!chef && o.required && <strong>必填</strong>}
        </small>
        {o.kind === 'text' ? (
          <input
            aria-label={o.name}
            placeholder={chef ? '填写做法' : '可以告诉大厨你的偏好'}
            maxLength={120}
            value={v[0] || ''}
            onChange={(e) => change(e.target.value ? [e.target.value] : [])}
          />
        ) : (
          <div className={'chips ' + o.kind} role="group" aria-label={o.name}>
            {o.values.map((a) => (
              <button
                type="button"
                key={a}
                aria-pressed={v.includes(a)}
                onClick={() =>
                  change(
                    v.includes(a)
                      ? v.filter((b) => b !== a)
                      : o.kind === 'one'
                        ? [a]
                        : [...v, a],
                  )
                }
              >
                <span className="choice-mark">
                  {o.kind === 'many' && v.includes(a) && <Check size={12} />}
                </span>
                {a}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  })
}
