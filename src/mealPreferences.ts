import type { Dish, Item, Party, Preparation, Serving } from './shared'

// An early cutoff can leave a future meal waiting for prep. Times are China local.
function startsAt(m: Party) {
  return Date.parse(m.starts + '+08:00')
}

export function currentMeal(m: Party, now = Date.now()) {
  return m.opened || startsAt(m) + 2 * 3600_000 > now
}

export function preferredMeal(meals: Party[], last: number, now = Date.now()) {
  const current = meals.filter(m => currentMeal(m, now))
  const scheduled = current.filter(m => m.starts)
  scheduled.sort((a, b) => Math.abs(startsAt(a) - now) - Math.abs(startsAt(b) - now))
  return current.find(m => m.id === last)
    ?? scheduled[0]
    ?? current.find(m => m.orders.length || m.participants.length)
    ?? current[0]
    ?? meals.find(m => m.id === last)
    ?? meals[0]
}

// Presence and saved orders have different lifetimes. Never match by nickname.
export function dinerRows(party: Party, people: Party['participants']) {
  const orders = new Map(party.orders.map((order) => [order.id, order]))
  const active = people.map((person) => {
    const order = person.order_id ? orders.get(person.order_id) : undefined
    if (order) orders.delete(order.id)
    return {
      key: 'guest-' + person.id,
      name: person.alias,
      status: !party.opened ? '已截止' : person.ready ? '已点好' : '点菜中',
      order,
    }
  })
  const saved = Array.from(orders.values(), (order) => ({
    key: 'order-' + order.id,
    name: order.name || '点单 #' + order.id,
    status: party.opened ? '暂时离席的点单' : '已截止',
    order,
  }))
  return [...active, ...saved]
}

type Selection = NonNullable<Item['selections']>[number]
type Request = {
  id: number
  who: string
  choices: string[]
  selections: Selection[]
}
type DishInfo = {
  requests: Request[]
  conflicts: Map<string, Set<string>>
}
export type Reminder = { text: string; sources: Set<string>; allergy: boolean }
export type MealInfo = {
  byDish: Map<number, DishInfo>
  reminders: Reminder[]
  notes: { who: string; note: string; id: number }[]
}
export const allergyWords = /过敏|過敏|不耐受|敏感体质|allerg|intoleran/i
const avoidWords =
  /忌口|禁忌|忌食|不吃|不能吃|不要放|不放|不能碰|不能喝|不能食用|不可以吃|不加|不要|避开|素食|清真|少油|少盐|无麸质/

// Older receipts only stored the text shown on the order.
function selections(item: Item, dish?: Dish): Selection[] {
  if (item.selections) return item.selections
  return item.choices.map((label) => {
    const option = dish?.options.find((o) => label.startsWith(o.name + '：'))
    const pos = option?.name.length ?? label.indexOf('：')
    const name = pos < 0 ? '备注' : label.slice(0, pos)
    const value = label.slice(pos + 1)
    const kind =
      option?.kind ??
      (name === '辣度' ? 'one' : name === '忌口' ? 'many' : 'text')
    return { name, kind, values: kind === 'many' ? value.split('、') : [value] }
  })
}

export function mealInfo(
  party: Party,
  dishes: Dish[],
  plan: Serving[] = party.plan ?? [],
): MealInfo {
  const catalog = new Map(dishes.map((d) => [d.id, d]))
  const byDish = new Map<number, DishInfo>()
  const notes: MealInfo['notes'] = []
  const grouped = new Map<string, Reminder>()
  function remind(text: string, source: string, allergy: boolean) {
    const entry = grouped.get(text) ?? {
      text,
      sources: new Set<string>(),
      allergy,
    }
    entry.sources.add(source)
    entry.allergy ||= allergy
    grouped.set(text, entry)
  }
  function collect(name: string, values: string[], source: string) {
    for (const raw of values) {
      const value = raw.trim()
      if (!value) continue
      const allergy = allergyWords.test(name) || allergyWords.test(value)
      if (allergy || avoidWords.test(name) || avoidWords.test(value)) {
        const text =
          name === '忌口' || name === '备注' ? value : name + '：' + value
        remind(text, source, allergy)
      }
    }
  }
  const names = new Map<string, number>()
  for (const o of party.orders) names.set(o.name, (names.get(o.name) || 0) + 1)
  for (const o of party.orders) {
    const who = o.name
      ? names.get(o.name) === 1 && o.name !== '大厨'
        ? o.name
        : o.name + ' #' + o.id
      : '点单 #' + o.id
    if (o.note) {
      if (allergyWords.test(o.note) || avoidWords.test(o.note))
        remind(o.note, who, allergyWords.test(o.note))
      else notes.push({ who, note: o.note, id: o.id })
    }
    for (const item of o.items) {
      const info: DishInfo = byDish.get(item.id) ?? {
        requests: [],
        conflicts: new Map(),
      }
      byDish.set(item.id, info)
      const selectedOptions = selections(item, catalog.get(item.id))
      info.requests.push({
        who,
        id: o.id,
        choices: item.choices,
        selections: selectedOptions,
      })
      for (const { name, kind, values } of selectedOptions) {
        if (kind === 'one' && values.length === 1) {
          const selected = info.conflicts.get(name) ?? new Set<string>()
          selected.add(values[0])
          info.conflicts.set(name, selected)
        }
        collect(name, values, who + ' · ' + item.name)
      }
    }
  }
  // A draft replaces the saved plan. Chef edits must never affect guest counts or conflicts.
  const savedNames = new Map(party.plan?.map((d) => [d.id, d.name]))
  for (const dish of plan) {
    const name =
      savedNames.get(dish.id) ??
      catalog.get(dish.id)?.name ??
      '菜品 #' + dish.id
    const variants = dish.variants?.length ? dish.variants : [dish]
    variants.forEach((part, i) => {
      const source =
        '大厨 · ' + name + (variants.length > 1 ? ' · 做法 ' + (i + 1) : '')
      for (const [option, values] of Object.entries(part.answers ?? {})) {
        collect(option, values, source)
      }
      if (part.note) collect('备注', [part.note], source)
    })
  }
  for (const info of byDish.values()) {
    for (const [name, values] of info.conflicts)
      if (values.size < 2) info.conflicts.delete(name)
  }
  return {
    byDish,
    notes,
    reminders: [...grouped.values()].sort(
      (a, b) => Number(b.allergy) - Number(a.allergy),
    ),
  }
}

export function conflictLabel(info?: DishInfo) {
  return info
    ? [...info.conflicts]
        .map(([k, v]) => k + '不同 · ' + [...v].join(' / '))
        .join('，')
    : ''
}

export function flavor(item: Preparation) {
  return [...Object.values(item.answers || {}).flat(), item.note]
    .filter(Boolean)
    .join(' · ')
}

// Only copy explicit selections still offered by the recipe. Never interpret free text as instructions.
export function suggestSplit(dish: Dish, info?: DishInfo) {
  if (!info?.conflicts.size) return
  const single = dish.options.find((o) => {
    const values = info.conflicts.get(o.name)
    return (
      o.kind === 'one' &&
      values &&
      [...values].every((v) => o.values.includes(v))
    )
  })
  if (!single) return
  const avoid = dish.options.find((o) => o.name === '忌口' && o.kind === 'many')
  const values = info.conflicts.get(single.name)!
  const parts = single.values
    .filter((v) => values.has(v))
    .map((v) => {
      const answers: Record<string, string[]> = { [single.name]: [v] }
      if (avoid) {
        const group = info.requests.filter((r) =>
          r.selections.some(
            (s) =>
              s.kind === 'one' &&
              s.name === single.name &&
              s.values.includes(v),
          ),
        )
        const exclusions = avoid.values.filter((a) =>
          group.some((r) =>
            r.selections.some(
              (s) =>
                s.name === avoid.name &&
                s.kind === 'many' &&
                s.values.includes(a),
            ),
          ),
        )
        if (exclusions.length) answers[avoid.name] = exclusions
      }
      return { servings: 1, answers }
    })
  return { name: single.name, parts }
}

export function portions(parts: Preparation[]) {
  return parts.reduce((total, v) => total + v.servings, 0)
}
