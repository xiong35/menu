import { useTableFeed } from './useTableFeed'
import { PageStatus, Progress } from './Feedback'
import { ThemeAvatar } from './Skin'
import { useEffect, useState } from 'react'
import { version } from '../package.json'
import {
  ArrowLeft,
  Eye,
  EyeOff,
  Github,
  MoreHorizontal,
  Settings,
  LogOut,
  Pencil,
  Plus,
  Trash,
  X,
} from 'lucide-react'
import {
  api,
  ApiError,
  copy,
  Sheet,
  type Dashboard,
  type Dish,
  type Message,
  type Meal,
  type Party,
} from './shared'
import { Panda, Art } from './Art'
import { DishEditor } from './DishEditor'
import { Pantry, ExportButton } from './Ingredients'
import { MealWorkspace, type MealStep } from './MealWorkspace'
import { inSmallUnits, smallUnit } from './units'
import { QuotesPanel } from './Quotes'
import { Categories } from './DishBrowser'
import { currentMeal, preferredMeal } from './mealPreferences'
import { ChefMenu, MenuPreview } from './ChefMenu'

type Action = (url: string, data?: unknown, del?: boolean) => Promise<boolean>
const recipeTabs = ['菜品', '分类', '食材'] as const
type Section = '饭局' | typeof recipeTabs[number] | '设置' | '语录'
const mealKey = 'bear-kitchen-meal'
const repository = 'https://github.com/xiong35/menu'
// Local previews can be ahead of the latest published tag.
const preview = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const releases = repository + '/releases'

export default function Admin({ say }: { say: Message }) {
  return (
    <div className="admin-shell">
      <Kitchen say={say} />
      <footer className="admin-footer">
        <a
          href={repository}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="GitHub 项目 xiong35/menu（新窗口打开）"
        >
          <Github size={14} aria-hidden="true" />
          xiong35/menu
        </a>
        <a
          className="admin-version"
          href={preview ? releases : `${releases}/tag/v${version}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`v${version}，查看${preview ? '已发布版本' : '更新说明'}（新窗口打开）`}
        >
          v{version}
        </a>
      </footer>
    </div>
  )
}

function Kitchen({ say }: { say: Message }) {
  const [step, setStep] = useState<MealStep>('点单')
  const [dishCategory, chooseCategory] = useState(0)
  const [manageDish, more] = useState<Dish>()
  const [session, setSession] = useState<{ admin: boolean; demo: boolean }>()
  const [dash, setDash] = useState<Dashboard>()
  const [tab, setTab] = useState<Section>('饭局'),
    [active, select] = useState(0)
  const [pass, setPass] = useState(''),
    [error, fail] = useState(''),
    [pending, setPending] = useState('')
  const busy = !!pending
  const [stale, setStale] = useState(false)
  const [previewId, setPreviewId] = useState<number>()
  const [edit, setEdit] = useState<Dish>(),
    [party, setParty] = useState<Meal>()
  const [category, setCat] = useState({ id: 0, name: '' }),
    [planId, setPlanId] = useState<number>()
  const plan = planId === active
  const get = async () => {
    const d = await api<Dashboard>('admin/data')
    // Normalize editable recipes without rewriting saved meal snapshots.
    for (const dish of d.dishes)
      dish.ingredients = dish.ingredients.map(inSmallUnits)
    for (const item of d.ingredients) item.unit = smallUnit(item.unit)
    setStale(false)
    setDash(d)
    let last = 0
    try {
      last = Number(localStorage.getItem(mealKey))
    } catch { /* Storage is optional. */ }
    select(id => d.meals.some(x => x.id === id) ? id : preferredMeal(d.meals, last)?.id ?? 0)
    return d
  }
  // Only show the password form after an explicit signed-out response.
  async function init() {
    fail('')
    setSession(undefined)
    try {
      const s = await api<{ admin: boolean; demo: boolean }>('session')
      if (typeof s.admin !== 'boolean')
        throw Error('无法确认登录状态，请重试。')
      setSession(s)
      if (s.admin) await get()
    } catch (e) {
      if (e instanceof ApiError && e.status === 401)
        setSession((s) => s && { ...s, admin: false })
      fail((e as Error).message)
    }
  }
  useEffect(() => {
    init()
  }, [])
  async function login() {
    if (busy || !session) return
    setPending('login')
    fail('')
    try {
      await api('login', { password: pass })
      setPass('')
      setSession({ ...session, admin: true })
      await get()
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setSession(session)
      fail((e as Error).message)
    } finally {
      setPending('')
    }
  }
  async function logout() {
    if (busy) return
    setPending('logout')
    fail('')
    try {
      await api('admin/logout', {})
      location.reload()
    } catch (e) {
      fail((e as Error).message)
      setPending('')
    }
  }
  const m = dash?.meals.find(m => m.id === active)
  useEffect(() => {
    setStep('点单')
    setPlanId(undefined)
    setPreviewId(undefined)
    if (!active) return
    try {
      localStorage.setItem(mealKey, String(active))
    } catch { /* Keep the current table in memory only. */ }
  }, [active])
  const updates = useTableFeed(tab === '饭局' && m ? m.token : '', () => {}, () => {
    setPreviewId(undefined)
    setPlanId(undefined)
    setParty(undefined)
    void reloadAfterSave()
  })
  useEffect(() => {
    if (!m?.expiresAt || busy || plan || party) return
    const wait = m.expiresAt * 1000 - Date.now()
    const id = window.setTimeout(() => void reloadAfterSave(), Math.max(2000, Math.min(wait + 500, 2147483647)))
    return () => clearTimeout(id)
  }, [m, busy, plan, party])
  const needsReview = !!(m && updates && updates.revision > m.revision)
  const activeIds = updates && updates.revision === m?.revision ? updates.activeIds : undefined
  const people = (m?.participants ?? []).filter((p) => !activeIds || activeIds.includes(p.id))
  const missingPeople = !!activeIds && activeIds.length > people.length
  useEffect(() => {
    // Never replace the version being reviewed in the chef editor.
    if (!m || plan || busy || (!needsReview && !missingPeople)) return
    let canceled = false
    const id = window.setTimeout(() => {
      api<Party>('admin/meals/' + m.id)
        .then((next) => {
          if (!canceled)
            setDash(
              (d) =>
                d && {
                  ...d,
                  meals: d.meals.map((row) =>
                    row.id === next.id && next.revision >= row.revision
                      ? next
                      : row,
                  ),
                },
            )
        })
        .catch(() => {
          if (!canceled) fail('点单有变，请刷新记录')
        })
    }, 180)
    return () => {
      canceled = true
      clearTimeout(id)
    }
  }, [updates, m?.id, plan, busy, needsReview, missingPeople])
  function close() {
    if (!busy) {
      fail('')
      setEdit(undefined)
      setParty(undefined)
      setPlanId(undefined)
    }
  }
  // A failed re-read must not invite a second submission of a saved change.
  async function reloadAfterSave() {
    try {
      await get()
    } catch {
      setStale(true)
    }
  }
  const act: Action = async (url, data, del) => {
    if (busy) return false
    setPending((del ? 'delete:' : '') + url)
    fail('')
    try {
      const result = await api<{ id?: number }>(
        'admin/' + url,
        data,
        del ? 'DELETE' : 'POST',
      )
      await reloadAfterSave()
      if (url === 'meals/0' && result.id) select(result.id)
      if (url.startsWith('categories/')) setCat({ id: 0, name: '' })
      if (url.startsWith('plan/')) {
        setStep('采购')
      }
      more(undefined)
      setEdit(undefined)
      setParty(undefined)
      setPlanId(undefined)
      if (!url.startsWith('shopping/'))
        say(
          del
            ? '已删除'
            : url.startsWith('plan/')
              ? '已更新采购清单'
              : '保存成功',
        )
      return true
    } catch (e) {
      fail((e as Error).message)
      if (!edit && !party && !plan && !manageDish) say((e as Error).message)
      return false
    } finally {
      setPending('')
    }
  }
  const title = () => (
    <header className="top">
      <div className="wrap line">
        <div className="brand">
          <ThemeAvatar />
          <a href="/">熊猫大酒楼 · 厨房</a>
        </div>
        <span className="spacer" />
        {session?.admin && dash && (
          <button className="icon kitchen-settings" aria-label="设置" title="设置"
            disabled={busy} aria-pressed={tab === '设置' || tab === '语录'}
            onClick={() => { fail(''); setTab('设置') }}>
            <Settings />
          </button>
        )}
        <a className="manage-link" href="/">
          <ArrowLeft size={16} />
          回菜单
        </a>
      </div>
    </header>
  )
  if (!session || (session.admin && !dash))
    return (
      <>
        {title()}
        <PageStatus
          label={session ? '正在加载厨房数据' : '正在检查登录状态'}
          error={error}
          retry={init}
        />
      </>
    )
  if (!session.admin || !dash)
    return (
      <>
        {title()}
        <main className="wrap admin">
          <form
            className="login panel"
            onSubmit={(e) => {
              e.preventDefault()
              login()
            }}
          >
            <span className="panda-frame lg">
              <Panda />
            </span>
            <h2>熊猫大酒楼 · 厨房</h2>
            {session?.demo ? (
              <p>本地体验模式，无需密码。</p>
            ) : (
              <label>
                管理密码
                <input
                  type="password"
                  autoComplete="current-password"
                  disabled={busy}
                  required
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                />
              </label>
            )}
            <p role="alert">{error}</p>
            <button className="primary wide" disabled={busy}>
              {busy ? <Progress>正在登录</Progress> : '进入厨房'}
            </button>
          </form>
        </main>
      </>
    )
  const selectedCategory = dash.categories.some((c) => c.id === dishCategory)
    ? dishCategory
    : 0
  const shownDishes = dash.dishes.filter(
    (d) => !selectedCategory || d.category === selectedCategory,
  )
  const categoryCounts = new Map([[0, dash.dishes.length]])
  for (const d of dash.dishes)
    categoryCounts.set(d.category, (categoryCounts.get(d.category) || 0) + 1)
  async function refresh(openChef = false) {
    if (busy) return false
    setPending(openChef ? 'chef' : 'refresh')
    fail('')
    try {
      const fresh = await get()
      if (m && !fresh.meals.some(row => row.id === m.id)) {
        say('饭局已不存在')
        return false
      }
      if (openChef && m) {
        say('')
        setPlanId(m.id)
      } else if (!plan) say('已刷新')
      return true
    } catch (e) {
      fail((e as Error).message)
      if (!plan) say((e as Error).message)
      return false
    } finally {
      setPending('')
    }
  }
  if (m && previewId === m.id)
    return (
      <MenuPreview
        party={m}
        people={people}
        dash={dash}
        error={error}
        refreshing={pending === 'refresh'}
        refresh={() => refresh()}
        close={() => {
          setPreviewId(undefined)
          window.scrollTo(0, 0)
        }}
      />
    )
  if (plan && m)
    return (
      <ChefMenu
        key={m.id}
        waiting={m.opened ? people.filter(p => !p.ready).length : 0}
        party={m}
        dash={dash}
        close={close}
        save={act}
        error={error || (needsReview ? '点单有变，请刷新核对后再确认' : '')}
        changed={needsReview}
        busy={busy}
        refreshing={pending === 'refresh'}
        reload={() => refresh()}
      />
    )
  const recipes = recipeTabs.some(name => name === tab)
  function create() {
    setParty({ id: 0, token: '', title: '', guests: 0, starts: '', opened: true })
  }
  return (
    <>
      {title()}
      <main className="wrap admin">
        {stale && (
          <div className="sync-warning" role="alert">
            修改已保存，列表未刷新。
            <button disabled={busy} className="link" onClick={() => refresh()}>
              {pending === 'refresh' ? <Progress>刷新中</Progress> : '重新加载'}
            </button>
          </div>
        )}
        <nav className="kitchen-nav" aria-label="厨房导航">
          <button disabled={busy} aria-pressed={tab === '饭局'} onClick={() => { setTab('饭局'); fail('') }}>
            饭局
          </button>
          <button disabled={busy} aria-pressed={recipes} onClick={() => { setTab('菜品'); fail('') }}>
            菜谱
          </button>
        </nav>
        {recipes && (
          <div className="subtabs kitchen-steps">
            {recipeTabs.map(name => (
              <button key={name} disabled={busy} aria-pressed={tab === name}
                onClick={() => { setTab(name); fail('') }}>{name}</button>
            ))}
          </div>
        )}
        {tab === '设置' && (
          <div className="panel settings">
            <h2>设置</h2>
            <p className="muted">{dash.mail ? '饭局汇总邮件已启用' : '未配置邮件，点菜单仅保存在厨房。'}</p>
            <button className="link" onClick={() => setTab('语录')}>
              <Pencil />
              大厨语录
            </button>
            <div className="tools">
              <ExportButton />
              <button className="link" disabled={busy} onClick={logout}>
                {pending === 'logout' ? (
                  <Progress>正在退出</Progress>
                ) : (
                  <>
                    <LogOut />
                    退出
                  </>
                )}
              </button>
            </div>
          </div>
        )}
        {tab === '语录' && (
          <button className="link" onClick={() => setTab('设置')}>
            <ArrowLeft />
            返回设置
          </button>
        )}
        {error && <p role="alert">{error}</p>}
        {tab === '饭局' && (
          <>
            {!dash.meals.some(row => currentMeal(row)) && (
              <div className="line new-table">
                <span className="muted">{m ? '暂无进行中的饭局' : '还没有饭局'}</span>
                {!m && (
                  <button className="link" disabled={busy} onClick={() => refresh()}>
                    {busy ? <Progress>刷新中</Progress> : '刷新'}
                  </button>
                )}
                <button className="primary" disabled={busy} onClick={create}><Plus /> 新建饭局</button>
              </div>
            )}
            {m && (
              <MealWorkspace key={m.id} meal={m} dash={dash} people={people} step={step}
                go={setStep} choose={select} create={create} edit={() => setParty(m)}
                preview={() => { setPreviewId(m.id); window.scrollTo(0, 0) }}
                refresh={refresh} pending={pending} say={say} act={act} />
            )}
          </>
        )}
        {tab === '菜品' && (
          <>
            <div className="line toolbar">
              <h2>菜品管理 · {shownDishes.length}</h2>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  dash.categories.length
                    ? setEdit({
                        id: 0,
                        name: '',
                        intro: '',
                        active: true,
                        featured: false,
                        category: selectedCategory || dash.categories[0].id,
                        ingredients: [],
                        options: [],
                        art: 0,
                        url: '',
                        image: '',
                      })
                    : say('请先新建分类')
                }
              >
                <Plus />
                添加菜品
              </button>
            </div>
            <div className="filters manage-categories">
              <Categories
                categories={dash.categories}
                counts={categoryCounts}
                cat={selectedCategory}
                onChoose={chooseCategory}
              />
            </div>
            <div className="panel">
              {!shownDishes.length && (
                <p className="muted">
                  {selectedCategory ? '这个分类还没有菜品。' : '还没有菜品。'}
                </p>
              )}
              {shownDishes.map((d) => (
                <div className="row" key={d.id}>
                  <button
                    className="editline"
                    disabled={busy}
                    onClick={() => setEdit(d)}
                  >
                    <div className="mini">
                      <Art {...d} priority="nearby" />
                    </div>
                    <div>
                      <b>{d.name}</b>
                      <small>
                        {dash.categories.find((c) => c.id === d.category)?.name}{' '}
                        · {d.active ? '已上架' : '已下架'} · {d.options.length}{' '}
                        个选项
                      </small>
                    </div>
                  </button>
                  <button
                    role="switch"
                    className="icon availability"
                    title={d.active ? '下架' : '上架'}
                    aria-checked={d.active}
                    aria-label={d.name + '上架'}
                    disabled={busy}
                    onClick={() =>
                      act('availability/' + d.id, { active: !d.active })
                    }
                  >
                    {pending === 'availability/' + d.id ? (
                      <Progress />
                    ) : d.active ? (
                      <Eye />
                    ) : (
                      <EyeOff />
                    )}
                  </button>
                  <button
                    aria-label={'更多操作 · ' + d.name}
                    className="icon"
                    disabled={busy}
                    onClick={() => more(d)}
                  >
                    <MoreHorizontal size={20} />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        {manageDish && (
          <Sheet
            busy={busy}
            title={manageDish.name}
            close={() => !busy && more(undefined)}
          >
            <div className="body settings">
              <button
                className="link"
                onClick={() => {
                  setEdit(manageDish)
                  more(undefined)
                }}
              >
                <Pencil />
                编辑菜品
              </button>
              <button
                className="link danger"
                disabled={busy}
                onClick={() =>
                  confirm(
                    '删除「' + manageDish.name + '」？以前的点菜记录会保留。',
                  ) && act('dishes/' + manageDish.id, undefined, true)
                }
              >
                {busy ? (
                  <Progress>删除中</Progress>
                ) : (
                  <>
                    <Trash />
                    删除菜品
                  </>
                )}
              </button>
              {error && <p role="alert">{error}</p>}
            </div>
          </Sheet>
        )}
        {tab === '分类' && (
          <div className="panel">
            <h2>分类管理</h2>
            <form
              className="line toolbar"
              onSubmit={(e) => {
                e.preventDefault()
                act('categories/' + category.id, category)
              }}
            >
              <input
                placeholder="分类名称"
                disabled={busy}
                aria-label="分类名称"
                maxLength={32}
                value={category.name}
                onChange={(e) => setCat({ ...category, name: e.target.value })}
                required
              />
              <button className="primary" disabled={busy}>
                {pending.startsWith('categories/') ? (
                  <Progress>保存中</Progress>
                ) : category.id ? (
                  '保存'
                ) : (
                  '添加分类'
                )}
              </button>
              {!!category.id && (
                <button
                  className="icon"
                  type="button"
                  onClick={() => setCat({ id: 0, name: '' })}
                >
                  <X />
                </button>
              )}
            </form>
            {dash.categories.map((c) => (
              <div className="row" key={c.id}>
                <b>{c.name}</b>
                <small>
                  {dash.dishes.filter((d) => d.category === c.id).length} 道
                </small>
                <span className="spacer" />
                <button
                  className="icon"
                  disabled={busy}
                  onClick={() => setCat(c)}
                  aria-label={'编辑' + c.name}
                >
                  <Pencil />
                </button>
                <button
                  className="icon"
                  onClick={() =>
                    confirm('删除分类「' + c.name + '」？') &&
                    act('categories/' + c.id, undefined, true)
                  }
                  disabled={busy}
                  aria-label={'删除' + c.name}
                >
                  {pending === 'delete:categories/' + c.id ? (
                    <Progress />
                  ) : (
                    <Trash />
                  )}
                </button>
              </div>
            ))}
          </div>
        )}
        {tab === '食材' && (
          <Pantry items={dash.ingredients} reload={reloadAfterSave} say={say} />
        )}
        {tab === '语录' && (
          <QuotesPanel quotes={dash.quotes || []} act={act} pending={pending} />
        )}
        {party && (
          <Sheet
            title={party.id ? '编辑饭局' : '新建饭局'}
            close={close}
            busy={busy}
            dirty={
              party.id
                ? party.title !== m?.title || party.starts !== m.starts || party.guests !== m.guests
                : !!(party.title || party.starts || party.guests !== 0)
            }
          >
            <form
              onSubmit={(e) => {
                e.preventDefault()
                act('meals/' + party.id, party)
              }}
            >
              <div className="body" inert={busy}>
                <label>
                  饭局名称
                  <input
                    required
                    placeholder="例如，周末家宴"
                    maxLength={36}
                    value={party.title}
                    onChange={(e) =>
                      setParty({ ...party, title: e.target.value })
                    }
                  />
                </label>
                <label>
                  吃饭时间（选填）
                  <input
                    type="datetime-local"
                    value={party.starts}
                    onChange={(e) =>
                      setParty({ ...party, starts: e.target.value })
                    }
                  />
                </label>
                <label>
                  聚餐人数（选填）
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={party.guests || ''}
                    onChange={(e) =>
                      setParty({ ...party, guests: Number(e.target.value) })
                    }
                  />
                </label>
                <p role="alert">{error}</p>
              </div>
              <footer>
                <button className="primary wide" disabled={busy}>
                  {busy ? <Progress>保存中</Progress> : '保存饭局'}
                </button>
              </footer>
            </form>
          </Sheet>
        )}
        {edit && (
          <DishEditor
            initial={edit}
            dash={dash}
            save={act}
            busy={busy}
            error={error}
            close={close}
          />
        )}
      </main>
    </>
  )
}
