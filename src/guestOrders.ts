import type { api, Dish, GuestData, Receipt } from './shared'

export type Pick = { id: number; answers: Record<string, string[]> }
type Order = { items: Pick[]; name: string; note: string }
type OrderResult = { id: number; token: string; title: string }
const historyKey = 'bear-receipts'
const historyLimit = 80
const aliasKey = 'bear-guest-alias'

function load<T>(name: string, defaultValue: T): T {
  try {
    return JSON.parse(localStorage.getItem(name) ?? 'null') ?? defaultValue
  } catch {
    return defaultValue
  }
}

function save(name: string, value: unknown) {
  try {
    localStorage.setItem(name, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export const aliasLimit = 24

// The nickname follows this browser across invitations. Editor keys stay per table.
export function savedGuestAlias() {
  const saved = load<unknown>(aliasKey, null)
  if (typeof saved === 'string' && saved.trim() && saved.length <= aliasLimit)
    return saved.trim()
}

export function guestAlias(dishes: Dish[], prefixes: string[]) {
  const saved = savedGuestAlias()
  if (saved) return saved
  const alias = randomGuestAlias(dishes, prefixes)
  rememberGuestAlias(alias)
  return alias
}

// In a shared table, cycling through candidates must not publish or save each one.
export function randomGuestAlias(
  dishes: Dish[],
  prefixes: string[],
  replace?: string,
) {
  const pick = (values: string[]) =>
    values[Math.floor(Math.random() * values.length)]
  const names = new Set<string>()
  for (const dish of dishes) {
    if (!dish.active) continue
    for (const ingredient of dish.ingredients) {
      const name = ingredient.name.trim()
      if (name && name.length < aliasLimit) names.add(name)
    }
  }
  // Keep both halves intact, including when a long ingredient only fits one prefix.
  const fits = (name: string, prefix: string) =>
    prefix.length + name.length <= aliasLimit && prefix + name !== replace
  const name =
    pick([...names].filter((n) => prefixes.some((p) => fits(n, p)))) ?? '小葱'
  return pick(prefixes.filter((p) => fits(name, p))) + name
}

export function rememberGuestAlias(value: string) {
  const alias = value.trim()
  if (alias && alias.length <= aliasLimit) save(aliasKey, alias)
}

export function proof() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
}

export function labels(item: Pick) {
  return Object.entries(item.answers)
    .filter(([, v]) => v.length)
    .map(([k, v]) => k + '：' + v.join('、'))
}

// Each invitation has its own cart. Keep the original keys for existing browsers.
export function guestCart(invite: string) {
  const key = 'bear-menu-v1:' + invite
  const proofKey = key + ':proof'
  return {
    read() {
      return {
        items: load<Pick[]>(key, []),
        proof: load<string>(proofKey, '') || proof(),
      }
    },
    persistProof(value: string) {
      save(proofKey, value)
    },
    replace(items: Pick[]) {
      const draft = { items, proof: proof() }
      save(key, items)
      save(proofKey, draft.proof)
      return draft
    },
    async submit(
      send: typeof api,
      meal: GuestData['meal'],
      payload: Order & { proof: string },
    ): Promise<OrderResult> {
      // Persist before sending so a retry after a lost response reuses the same order.
      save(proofKey, payload.proof)
      if (!meal) return send<OrderResult>('orders', payload)
      const { id } = await send<{ id: number }>('orders/' + meal.token, payload)
      return { id, token: meal.token, title: meal.title }
    },
  }
}

export function loadReceipts() {
  return load<Receipt[]>(historyKey, [])
}

export function groupReceipts(orders: Receipt[]) {
  const groups = new Map<string, Receipt[]>()
  for (const order of orders) {
    const key = order.invite || 'order:' + order.id
    const group = groups.get(key)
    if (group) group.push(order)
    else groups.set(key, [order])
  }
  return [...groups.values()]
}

export function saveReceipts(orders: Receipt[]) {
  return save(historyKey, orders)
}

export function withReceipt(
  orders: Receipt[],
  result: OrderResult,
  order: Order,
  dishes: Dish[],
): Receipt[] {
  const receipt: Receipt = {
    id: result.id,
    meal: result.title,
    invite: result.token,
    name: order.name,
    note: order.note,
    items: order.items.map((item) => ({
      id: item.id,
      name: dishes.find((d) => d.id === item.id)?.name || '已下架',
      choices: labels(item),
    })),
    updated: Date.now() / 1000,
  }
  return [receipt, ...orders.filter((r) => r.id !== result.id)].slice(
    0,
    historyLimit,
  )
}
