import { useEffect, useState } from 'react'
import { Panda } from './Art'

export function Progress({ children }: { children?: string }) {
  return (
    <span
      className="waiting"
      role="status"
      aria-label={children ? undefined : '处理中'}
    >
      <i aria-hidden="true" />
      {children}
    </span>
  )
}

export function PageStatus({
  label,
  error,
  retry,
  home,
}: {
  label: string
  error?: string
  retry?: () => void
  home?: boolean
}) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (error) return
    const timer = window.setTimeout(() => setSlow(true), 4000)
    return () => clearTimeout(timer)
  }, [error])
  return (
    <div className="empty screen-empty page-status">
      <span className="panda-frame lg">
        <Panda />
      </span>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <div className="chips">
            <button
              className="primary"
              onClick={retry ?? (() => location.reload())}
            >
              重试
            </button>
            {home && (
              <button className="soft" onClick={() => location.replace('/')}>
                回菜单
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <Progress>{label}</Progress>
          <small role="status">{slow ? '连接有点慢，请稍候' : ''}</small>
        </>
      )}
    </div>
  )
}
