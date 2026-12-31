import { apiBase, published } from './endpoints'
import { useEffect, useState } from 'react'
import type { GuestData } from './shared'

const FALLBACK_QUOTES = [
  '本店荣获我家客厅米其林零星推荐',
  '欢迎光临熊猫大酒楼，本店免单，但洗碗名额有限，先到先得',
  '本店所有菜品均采用大概、好像、差不多精准调味法',
]

function chooseQuote(data?: GuestData, previous?: string) {
  const pool = data?.quotes?.length ? data.quotes : FALLBACK_QUOTES
  if (pool.length === 1) return pool[0]
  const choices = pool.filter((q) => q !== previous)
  return choices[Math.floor(Math.random() * choices.length)] ?? pool[0]
}

function matchesMenu(data: GuestData, invite: string) {
  return (
    Array.isArray(data?.categories) &&
    Array.isArray(data.dishes) &&
    Array.isArray(data.counts) &&
    Array.isArray(data.quotes) &&
    (invite ? data.meal?.token === invite : data.meal === null)
  )
}

function initialMenu(invite: string) {
  const seed = document.getElementById('menu-data')
  if (!seed?.textContent) return
  try {
    const data: GuestData = JSON.parse(seed.textContent)
    if (matchesMenu(data, invite)) return data
  } catch {
    // Older or incomplete HTML can still load via the live API.
  }
}

async function loadMenu(invite: string, signal: AbortSignal): Promise<GuestData> {
  if (published && !invite) {
    const cdn = new AbortController()
    const cancel = () => cdn.abort()
    const timeout = window.setTimeout(cancel, 3500)
    signal.addEventListener('abort', cancel)
    try {
      // Match the anonymous preload so the browser can reuse its response.
      const response = await fetch('/menu.json', {
        credentials: 'same-origin',
        signal: cdn.signal,
      })
      if (response.ok) {
        const data = await response.json()
        if (
          matchesMenu(data, invite) &&
          Number.isFinite(data.validUntil) &&
          data.validUntil * 1000 > Date.now() &&
          !data.counts.length &&
          data.total === 0
        )
          return data
      }
    } catch (error) {
      if (signal.aborted) throw error
      // Fall back to the API when the public snapshot is unavailable.
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
    }
  }
  const response = await fetch(
    apiBase + 'menu?token=' + encodeURIComponent(invite),
    {
      credentials: 'include',
      headers: { 'X-Menu': '1' },
      signal,
    },
  )
  const data = await response.json()
  if (!response.ok || !matchesMenu(data, invite))
    throw new Error(data?.detail || '菜单加载失败，请稍后重试')
  return data
}

// The catalogue lasts for this page. Live table changes arrive via useTableFeed.
export function useGuestMenu(invite: string) {
  const [data, setData] = useState(() => initialMenu(invite))
  const [error, setError] = useState('')
  const [quote, setQuote] = useState(() => chooseQuote(data))

  useEffect(() => {
    if (data || error) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(() => {
      controller.abort()
      setError('加载菜单超时，请检查网络后重试。')
    }, 15000)
    loadMenu(invite, signal)
      .then((result) => {
        if (signal.aborted) return
        setData(result)
        setQuote(chooseQuote(result))
      })
      .catch((e) => {
        if (!signal.aborted)
          setError(
            e instanceof TypeError
              ? '暂时无法连接菜单，请检查网络后重试。'
              : e.message || '菜单加载失败，请稍后重试',
          )
      })
      .finally(() => clearTimeout(timer))
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [invite, data, error])

  // Switch the homepage to the new table without fetching the catalogue again.
  function enterTable({ token, title }: { token: string; title: string }) {
    const path = '/i/' + encodeURIComponent(token)
    try {
      history.replaceState({ ...history.state, depth: 0 }, '', path)
    } catch {
      location.replace(path)
    }
    const meal = { token, title, starts: '', guests: 0, opened: true }
    setData((menu) => menu && { ...menu, meal })
  }

  return {
    data,
    enterTable,
    error,
    retry: () => setError(''),
    quote,
    rollQuote: () => setQuote((prev) => chooseQuote(data, prev)),
  }
}
