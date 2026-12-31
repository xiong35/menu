import { useBackLayer } from './navigation'
import { apiBase } from './endpoints'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Expand, X } from 'lucide-react'
export type Option = {
  name: string
  kind: 'one' | 'many' | 'text'
  required: boolean
  values: string[]
}
export type PantryItem = {
  id: number
  name: string
  unit: string
  dishes: string[]
}
export type Quote = {
  id: number
  text: string
  active: boolean
}
export type Ingredient = {
  id?: number
  name: string
  amount: number | null
  unit: string
  done?: boolean
  bought?: number
}
export type Dish = {
  id: number
  name: string
  intro: string
  category: number
  art: number
  image: string
  url: string
  ingredients: Ingredient[]
  options: Option[]
  memo?: string
  active: boolean
  featured: boolean
}
export type Meal = {
  id: number
  title: string
  starts: string
  guests: number
  token: string
  opened: boolean
  expiresAt?: number | null
}
export type Catalog = {
  categories: { id: number; name: string }[]
  dishes: Dish[]
}
export type GuestData = Catalog & {
  quotes?: string[]
  meal: Omit<Meal, 'id'> | null
  counts: { id: number; count: number; name: string; aliases: string[] }[]
  total: number
  participants?: number
  ready?: number
}
export type Item = {
  ingredients?: Ingredient[]
  id: number
  name: string
  choices: string[]
  selections?: Omit<Option, 'required'>[]
}
export type Receipt = {
  id: number
  name: string
  items: Item[]
  note: string
  updated: number
  meal?: string
  invite?: string
}
export type Serving = Preparation & { id: number; variants?: Preparation[] }
export type Preparation = {
  servings: number
  answers?: Record<string, string[]>
  note?: string
}
export type Party = Meal & {
  mailStatus: 'off' | 'queued' | 'failed' | 'sent' | null
  revision: number
  created_by: 'legacy' | 'guest' | 'chef'
  last_activity_at: number | null
  participants: { id: number; alias: string; ready: number; order_id: number | null }[]
  orders: Receipt[]
  excluded: number[]
  shopping: Ingredient[]
  plan: (Serving & { requested?: boolean; name: string; ingredients?: Ingredient[] })[]
}
export type Dashboard = Catalog & {
  ingredients: PantryItem[]
  quotes: Quote[]
  meals: Party[]
  mail: boolean
  tos: boolean
}
export type Message = (s: string) => void
export class ApiError extends Error {
  status: number
  retryAfter: number
  constructor(status: number, message: string, retryAfter = 15) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}
export async function api<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
): Promise<T> {
  const file = body instanceof Blob
  const read = method === 'GET' || path === 'login'
  const controller = new AbortController()
  const timer = window.setTimeout(
    () => controller.abort(),
    read ? 15000 : 60000,
  )
  try {
    const r = await fetch(apiBase + path, {
      credentials: 'include',
      signal: controller.signal,
      method,
      headers: {
        'X-Menu': '1',
        ...(file ? {} : { 'Content-Type': 'application/json' }),
      },
      body: file ? body : JSON.stringify(body),
    })
    const data = await r.json().catch((e) => {
      if (r.ok || controller.signal.aborted) throw e
      return {}
    })
    if (!r.ok)
      throw new ApiError(
        r.status,
        typeof data.detail === 'string'
          ? data.detail
          : r.status === 422
            ? '有内容未填或过长，请检查'
            : r.status === 413
              ? '内容太大，请精简后重试'
              : '操作失败，请稍后重试',
        Number(data.retryAfter || r.headers.get('Retry-After')) || 15,
      )
    return data
  } catch (e) {
    if (e instanceof ApiError) throw e
    const message = controller.signal.aborted ? '连接超时' : '暂时无法连接服务'
    throw new Error(
      message + (read ? '，请检查网络后重试。' : '，请先确认操作结果。'),
    )
  } finally {
    clearTimeout(timer)
  }
}
export function partySize(guests: number) {
  return guests ? `预计 ${guests} 人` : '人数待定'
}
export function when(s: string) {
  if (!s) return '用餐时间待定'
  const d = new Date(s)
  return `${d.getMonth() + 1}月${d.getDate()}日 周${'日一二三四五六'[d.getDay()]} ${s.slice(11, 16)}`
}
export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
}
export function Sheet({
  title,
  busy = false,
  thumbnail,
  fullImage,
  subtitle,
  children,
  dirty = false,
  close,
}: {
  title: string
  busy?: boolean
  thumbnail?: ReactNode
  fullImage?: ReactNode
  subtitle?: string
  children: ReactNode
  dirty?: boolean
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLDialogElement>(null)
  const [showFullImage, setShowFullImage] = useState(false)
  function dismiss() {
    if (busy || (dirty && !confirm('还有修改未保存，确定放弃修改吗？'))) return false
    close()
    return true
  }
  useBackLayer(true, dismiss)
  useBackLayer(showFullImage, () => {
    preview.current?.close()
    setShowFullImage(false)
    return true
  })
  useUnsavedChanges(dirty)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      el.close()
      if (!document.querySelector('dialog[open]')) document.body.style.overflow = ''
    }
  }, [])
  return (
    <>
      <dialog
        ref={ref}
        onCancel={(e) => {
          e.preventDefault()
          dismiss()
        }}
        aria-label={title}
        onClick={(e) => {
          if (e.target === ref.current) dismiss()
        }}
      >
        <section className="sheet">
          <header className="line">
            {thumbnail && (
              <button
                className="mini preview-trigger"
                type="button"
                aria-label={'查看' + title + '大图'}
                aria-haspopup="dialog"
                onClick={() => {
                  setShowFullImage(true)
                  preview.current?.showModal()
                }}
              >
                {thumbnail}
                <Expand size={11} aria-hidden="true" />
              </button>
            )}
            <div className="grow">
              <h2>{title}</h2>
              {subtitle && <small>{subtitle}</small>}
            </div>
            <button
              type="button"
              className="icon"
              aria-label="关闭"
              disabled={busy}
              onClick={dismiss}
            >
              <X />
            </button>
          </header>
          {children}
        </section>
      </dialog>
      {thumbnail && (
        <dialog
          ref={preview}
          className="dish-preview"
          onClose={() => setShowFullImage(false)}
          aria-label={title + '大图'}
          onClick={() => preview.current?.close()}
        >
          <button type="button" aria-label="关闭大图">
            <X size={20} />
          </button>
          {showFullImage && (fullImage ?? thumbnail)}
        </dialog>
      )}
    </>
  )
}
export function DishDiners({ names }: { names?: string[] }) {
  const [expanded, setExpanded] = useState(false)
  if (!names?.length) return null
  const compact = names.length > 3 || (names.length > 1 && names.join('、').length > 24)
  const preview = names[0].length > 10 || names.length === 2 ? 1 : 2
  const shown = compact && !expanded ? names.slice(0, preview) : names
  const list = shown.map((name, i) => (
    <span key={i}>
      {i > 0 && '、'}
      <bdi>{name}</bdi>
    </span>
  ))
  if (!compact) return <span className="dish-diners">{list}</span>
  return (
    <button
      type="button"
      className="dish-diners"
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      <span>{list}</span>
      <span>{expanded ? '收起' : `查看全部 ${names.length} 人`}</span>
    </button>
  )
}

export function OrderView({
  r,
  children,
}: {
  r: Receipt
  children?: ReactNode
}) {
  return (
    <article className="panel order">
      <header className="line">
        <b>
          {r.meal || r.name || '匿名客人'} · #{r.id}
        </b>
        <small>
          {new Date(r.updated * 1000).toLocaleString('zh-CN', {
            hour12: false,
          })}
        </small>
      </header>
      {r.items.map((i) => (
        <p key={i.id}>
          <strong>{i.name}</strong> <small>{i.choices.join(' · ')}</small>
        </p>
      ))}
      {r.note && <p>留言 · {r.note}</p>}
      {children}
    </article>
  )
}
export async function copy(text: string, say: Message) {
  try {
    await navigator.clipboard.writeText(text)
    say('已复制')
  } catch {
    window.prompt('请长按复制', text)
  }
}
