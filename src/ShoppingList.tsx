import { Progress } from './Feedback'
import { Check, ClipboardCopy } from 'lucide-react'
import type { Ingredient } from './shared'
import './shopping.css'

type Entry = Ingredient & { index: number }

function need(item: Ingredient) {
  if (item.amount == null) return '适量'
  if (item.bought && !item.done)
    return '补买 ' + Number((item.amount - item.bought).toFixed(8)) + item.unit
  return item.amount + item.unit
}

function groupItems(items: Ingredient[]) {
  const groups = new Map<string, Entry[]>()
  // Keep the original index when filtering the computed list.
  items.forEach((item, index) => {
    const entries = groups.get(item.name) || []
    entries.push({ ...item, index })
    groups.set(item.name, entries)
  })
  return Array.from(groups, ([name, entries]) => ({
    name,
    entries,
    done: entries.every((item) => item.done),
  }))
}

export function ShoppingList({
  items,
  busy,
  saving,
  pendingOnly,
  filter,
  toggle,
  copyList,
}: {
  items: Ingredient[]
  busy: boolean
  saving?: number
  pendingOnly: boolean
  filter: (pending: boolean) => void
  toggle: (index: number) => void
  copyList: (text: string) => void
}) {
  const groups = groupItems(items)
  const purchased = groups.filter((g) => g.done).length
  const visible = groups
    .filter((g) => !pendingOnly || !g.done)
    .map((g) => ({
      ...g,
      entries: g.entries.filter((item) => !pendingOnly || !item.done),
    }))

  function copy() {
    const lines = visible.map(({ name, entries, done }) => {
      if (!done && entries.some((e) => e.done)) {
        return (
          name +
          ' ' +
          entries.map((e) => (e.done ? '☑ ' : '□ ') + need(e)).join(' + ')
        )
      }
      return (done ? '☑ ' : '□ ') + name + ' ' + entries.map(need).join(' + ')
    })
    copyList(lines.join('\n'))
  }

  function quantity(item: Entry, single: boolean) {
    return (
      <button
        key={item.index}
        type="button"
        aria-label={item.name + ' ' + need(item)}
        aria-pressed={!!item.done}
        className={
          (single ? 'row shopping' : 'shopping') + (item.done ? ' done' : '')
        }
        disabled={busy}
        onClick={() => toggle(item.index)}
      >
        <span>
          {saving === item.index ? (
            <Progress />
          ) : (
            item.done && <Check size={16} />
          )}
        </span>
        {single && (
          <>
            {item.name}
            <span className="spacer" />
          </>
        )}
        {item.bought && !item.done ? (
          <span className="supplement">
            <small>
              共 {item.amount}
              {item.unit} · 已买 {item.bought}
              {item.unit}
            </small>
            {need(item)}
          </span>
        ) : (
          need(item)
        )}
      </button>
    )
  }

  return (
    <>
      <div className="line shopping-head">
        <b>
          已买齐 {purchased} / {groups.length} 种
        </b>
        <label>
          <input
            type="checkbox"
            checked={pendingOnly}
            onChange={(e) => filter(e.target.checked)}
          />
          只看未买
        </label>
      </div>
      <progress max={groups.length} value={purchased} aria-label="采购进度" />
      {!visible.length && <p className="muted">都买齐啦，准备开饭！</p>}
      {visible.map(({ name, entries, done }) =>
        entries.length === 1 ? (
          quantity(entries[0], true)
        ) : (
          <div
            key={name}
            className="row shopping-group"
            role="group"
            aria-label={name}
          >
            <b className={done ? 'bought' : ''}>{name}</b>
            <div className="shopping-amounts">
              {entries.map((entry) => quantity(entry, false))}
            </div>
          </div>
        ),
      )}
      <button
        className="soft copy-list"
        disabled={!visible.length}
        onClick={copy}
      >
        <ClipboardCopy />
        {pendingOnly ? '复制未买项' : '复制清单'}
      </button>
    </>
  )
}
