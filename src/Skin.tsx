import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react'
import { Panda } from './Art'

const skins = [
  ['draft', '轻细左轴'],
  ['classic', '极简原版'],
  ['pop', '底部中控'],
] as const
const defaultSkin = skins[0][0]
type Skin = (typeof skins)[number][0]
const kitchen = location.pathname === '/admin'
const key = kitchen ? 'bear-skin-kitchen' : 'bear-skin-menu'
function parse(value: string | null): Skin {
  return skins.find(([id]) => id === value)?.[0] ?? defaultSkin
}
function readSkin(): Skin {
  try {
    return parse(localStorage.getItem(key))
  } catch {
    return defaultSkin
  }
}
const Context = createContext<{ skin: Skin; choose: (id: Skin) => void }>({
  skin: defaultSkin,
  choose: () => {},
})
export const useSkin = () => useContext(Context).skin

export function SkinProvider({
  children,
  say,
}: {
  children: ReactNode
  say: (s: string) => void
}) {
  const [skin, setSkin] = useState(readSkin)
  useLayoutEffect(() => {
    document.documentElement.dataset.skin = skin
  }, [skin])
  useLayoutEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === key || e.key === null) setSkin(readSkin())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  function choose(id: Skin) {
    setSkin(id)
    try {
      localStorage.setItem(key, id)
    } catch {
      say('浏览器无法保存偏好，皮肤仅本次有效')
    }
  }
  return (
    <Context.Provider value={{ skin, choose }}>{children}</Context.Provider>
  )
}

export function ThemeAvatar() {
  const { skin, choose } = useContext(Context)
  const index = skins.findIndex(([id]) => id === skin)
  const [next, label] = skins[(index + 1) % skins.length]
  const title = '切换主题至' + label
  return (
    <button
      type="button"
      className="theme-avatar"
      aria-label={title}
      title={title}
      onClick={() => choose(next)}
    >
      {skin === 'draft' ? (
        <svg viewBox="0 0 36 36" width="32" height="32" aria-hidden="true">
          <circle
            cx="18"
            cy="18"
            r="15.8"
            fill="none"
            stroke="#C8C8C8"
            strokeWidth="0.9"
            strokeDasharray="18 3.5 5 3.5"
          />
          <line
            x1="18"
            y1="0.8"
            x2="18"
            y2="3.4"
            stroke="#8A8A8A"
            strokeWidth="1"
          />
          <line
            x1="18"
            y1="32.6"
            x2="18"
            y2="35.2"
            stroke="#8A8A8A"
            strokeWidth="1"
          />
          <line
            x1="0.8"
            y1="18"
            x2="3.4"
            y2="18"
            stroke="#8A8A8A"
            strokeWidth="1"
          />
          <polygon points="34.8,18 31.8,16.5 31.8,19.5" fill="#D93B32" />
          <circle cx="11.5" cy="10.8" r="2.8" fill="#141414" />
          <circle cx="24.5" cy="10.8" r="2.8" fill="#141414" />
          <circle
            cx="18"
            cy="19"
            r="9.4"
            fill="#FFFFFF"
            stroke="#141414"
            strokeWidth="1.25"
          />
          <rect
            x="18.3"
            y="16.5"
            width="1.8"
            height="3.8"
            rx="0.9"
            fill="#141414"
          />
          <rect
            x="21.9"
            y="16.5"
            width="1.8"
            height="3.8"
            rx="0.9"
            fill="#141414"
          />
        </svg>
      ) : (
        <span className="panda-frame">
          <Panda />
        </span>
      )}
    </button>
  )
}
