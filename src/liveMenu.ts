import type { Dish, Ingredient, Party } from './shared'
import { inSmallUnits } from './units.ts'

// plan contains only explicit chef decisions. An untouched dish follows demand.
export function currentMenu(meal: Party, dishes: Dish[]): Party['plan'] {
  const manual = new Map(meal.plan.map(row => [row.id, row]))
  const result = new Map<number, Party['plan'][number]>()
  const excluded = new Set(meal.excluded)
  const catalog = new Map(dishes.map(d => [d.id, d]))
  for (const order of meal.orders) {
    for (const item of order.items) {
      if (excluded.has(item.id) || result.has(item.id)) continue
      const { id, name, ingredients } = catalog.get(item.id) ?? item
      result.set(id, manual.get(id) ?? { id, name, ingredients, servings: 1 })
    }
  }
  for (const row of meal.plan) result.set(row.id, row)
  return [...result.values()]
}

function key(item: Ingredient) {
  return JSON.stringify([item.name, item.unit, item.amount == null])
}

const round = (n: number) => Number(n.toPrecision(15))

export function shoppingFor(plan: Party['plan'], purchases: Ingredient[]) {
  const totals = new Map<string, Ingredient>()
  for (const dish of plan) {
    for (const ingredient of dish.ingredients ?? []) {
      const item = inSmallUnits(ingredient)
      const id = key(item)
      const amount = item.amount == null ? null :
        round((totals.get(id)?.amount ?? 0) + item.amount * dish.servings)
      totals.set(id, { name: item.name, unit: item.unit, amount })
    }
  }
  const extra: Ingredient[] = []
  for (const purchase of purchases) {
    // Older lists store a partial purchase separately from the required amount.
    const amount = purchase.bought ?? (purchase.done ? purchase.amount : 0)
    if (amount === 0) continue
    const stock = inSmallUnits({ ...purchase, amount })
    const row = totals.get(key(stock))
    if (row) {
      row.done = stock.amount == null || stock.amount >= row.amount!
      row.bought = stock.amount ?? undefined
    }
    if (!row || (stock.amount != null && stock.amount > row.amount!))
      extra.push({ ...stock, amount: stock.amount == null ? null : round(stock.amount - (row?.amount ?? 0)) })
  }
  return { items: [...totals.values()], extra }
}

// Compare the saved decision separately from guest demand. An automatic dish
// disappearing is a guest change, not another chef editing the draft.
export function dishReview(meal: Party, id: number) {
  const manual = meal.plan.find(row => row.id === id)
  const requests = meal.orders.flatMap(order => {
    const item = order.items.find(row => row.id === id)
    return item || order.note ? [[order.id, order.name, order.note, item]] : []
  })
  return {
    decision: JSON.stringify([manual, meal.excluded.includes(id)]),
    guests: JSON.stringify(requests),
  }
}

export function purchaseChange(item: Ingredient) {
  const { name, unit, amount, done, bought } = item
  return { name, unit, amount, done: !done, expected: bought ?? (done ? amount : 0) }
}
