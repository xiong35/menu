import test from 'node:test'
import assert from 'node:assert/strict'
import { dinerRows, mealInfo, suggestSplit, portions, preferredMeal } from '../src/mealPreferences.ts'

test('kitchen resumes a valid table or picks the nearest reservation even after early cutoff', () => {
  const now = Date.parse('2030-01-01T09:00Z')
  const empty = { id: 1, opened: true, starts: '', orders: [], participants: [] }
  const active = { ...empty, id: 2, orders: [{}] }
  const early = { ...empty, id: 3, starts: '2030-01-01T18:00', opened: false }
  const later = { ...empty, id: 4, starts: '2030-01-02T12:00' }
  const past = { ...early, id: 5, starts: '2030-01-01T14:59' }
  const meals = [past, later, empty, active, early]
  assert.equal(preferredMeal(meals, 2, now), active)
  assert.equal(preferredMeal(meals, 5, now), early)
  assert.equal(preferredMeal(meals, 0, now + 3 * 3600_000), later)
  assert.equal(preferredMeal([empty, active], 99, now), active)
  assert.equal(preferredMeal([past], 0, now), past)
  assert.equal(preferredMeal([], 0, now), undefined)
})

test('chef preview joins diners by order ID and keeps saved orders separate from presence', () => {
  const party = { opened: true, orders: [order(1, []), order(2, ['少盐'])] }
  const people = [
    { id: 3, alias: '小雨', ready: 1, order_id: 2 },
    { id: 4, alias: '小熊', ready: 0, order_id: null },
  ]
  const rows = dinerRows(party, people)
  assert.deepEqual(rows.map(r => [r.name, r.status, r.order?.id]), [
    ['小雨', '已点好', 2],
    ['小熊', '点菜中', undefined],
    ['小雨', '暂时离席的点单', 1],
  ])
  assert.ok(dinerRows({ ...party, opened: false }, people).every(r => r.status === '已截止'))
})

const dish = {
  id: 1,
  options: [
    { name: '辣度', kind: 'one', values: ['不辣', '微辣', '特辣'] },
    { name: '忌口', kind: 'many', values: ['不要葱', '少油', '少盐'] },
    { name: '备注', kind: 'text', values: [] },
  ],
}
function order(id, choices, note = '', name = '小雨') {
  return { id, name, note, items: [{ id: 1, name: '豆腐', choices }] }
}
test('legacy choices are grouped by explicit single choices, merging restrictions within each group', () => {
  const orders = [
    order(1, ['辣度：微辣', '忌口：不要葱、少盐', '备注：多放肉']),
    order(2, ['辣度：不辣', '忌口：少油'], '花生过敏', ''),
    order(3, ['辣度：微辣', '忌口：少油、不要葱', '备注：多放肉、豆腐嫩点']),
  ]
  const info = mealInfo({ orders }, [dish])
  const requests = info.byDish.get(1)
  assert.equal(requests.conflicts.size, 1)
  assert.deepEqual([...requests.conflicts.get('辣度')], ['微辣', '不辣'])
  assert.equal(info.reminders[0].allergy, true)
  assert.deepEqual([...info.reminders[0].sources], ['点单 #2'])
  assert.deepEqual(
    [...info.reminders.find((r) => r.text === '不要葱').sources],
    ['小雨 #1 · 豆腐', '小雨 #3 · 豆腐'],
  )
  const split = suggestSplit(dish, requests)
  assert.equal(portions(split.parts), 2)
  assert.deepEqual(
    split.parts.map((p) => p.answers),
    [
      { 辣度: ['不辣'], 忌口: ['少油'] },
      { 辣度: ['微辣'], 忌口: ['不要葱', '少油', '少盐'] },
    ],
  )
  assert.equal(suggestSplit({ ...dish, options: [] }, requests), undefined)
})
test('different notes and multiple choices alone do not trigger a conflict', () => {
  const info = mealInfo(
    {
      orders: [
        order(1, ['忌口：少油', '备注：多放肉']),
        order(2, ['忌口：少盐', '备注：海鲜过敏']),
      ],
    },
    [dish],
  )
  assert.equal(info.byDish.get(1).conflicts.size, 0)
  assert.equal(info.reminders[0].text, '海鲜过敏')
  assert.equal(info.reminders[0].allergy, true)
  assert.equal(suggestSplit(dish, info.byDish.get(1)), undefined)
})
test('snapshots preserve custom options and original allergy messages even after recipe changes', () => {
  const orders = ['清蒸', '红烧'].map((v, i) => {
    const row = order(i + 1, [])
    row.items[0].selections = [
      { name: '做法', kind: 'one', values: [v] },
      { name: '备注', kind: 'text', values: ['牛奶过敏、不能加奶油'] },
    ]
    return row
  })
  const info = mealInfo({ orders }, [])
  assert.deepEqual(
    [...info.byDish.get(1).conflicts.get('做法')],
    ['清蒸', '红烧'],
  )
  assert.equal(info.reminders.length, 1)
  assert.equal(info.reminders[0].sources.size, 2)
  assert.equal(info.reminders[0].text, '牛奶过敏、不能加奶油')
})

test('a draft replaces saved chef restrictions without changing guest requests', () => {
  const orders = [
    order(1, ['忌口：不要香菜'], '', ''),
    {
      id: 2,
      name: '大厨',
      note: '',
      items: [{ id: 2, name: '番茄炒蛋', choices: ['忌口：少油'] }],
    },
  ]
  const party = {
    orders,
    plan: [
      { id: 2, name: '番茄炒蛋', servings: 1, answers: { 忌口: ['少糖'] } },
    ],
  }
  const draft = [
    { id: 2, servings: 1, answers: { 忌口: ['少油', '少盐'] }, note: '少油' },
  ]
  const info = mealInfo(party, [], draft)
  assert.deepEqual(
    info.reminders.map((r) => r.text),
    ['不要香菜', '少油', '少盐'],
  )
  assert.deepEqual(
    [...info.reminders[1].sources],
    ['大厨 #2 · 番茄炒蛋', '大厨 · 番茄炒蛋'],
  )
  assert.deepEqual([...info.reminders[2].sources], ['大厨 · 番茄炒蛋'])
  assert.equal(info.byDish.get(2).requests.length, 1)
  assert.deepEqual(
    mealInfo(party, [], []).reminders.map((r) => r.text),
    ['不要香菜', '少油'],
  )
  assert.deepEqual(
    mealInfo(party, []).reminders.map((r) => r.text),
    ['不要香菜', '少油', '少糖'],
  )
})

test('saved split preparations retain their sources and allergy warnings after catalog changes', () => {
  const orders = [order(1, ['忌口：少盐'], '花生过敏')]
  const dish = {
    id: 1,
    name: '麻婆豆腐',
    servings: 2,
    variants: [
      {
        servings: 1,
        answers: { 忌口: ['少盐'], 辣度: ['微辣'] },
        note: '花生过敏',
      },
      { servings: 1, answers: { 忌口: ['少盐'] }, note: '分开装盘' },
    ],
  }
  const info = mealInfo({ orders, plan: [dish] }, [
    { id: 1, name: '新菜名', options: [] },
  ])
  assert.equal(info.reminders.length, 2)
  assert.equal(info.reminders[0].allergy, true)
  assert.deepEqual(
    [...info.reminders[0].sources],
    ['小雨', '大厨 · 麻婆豆腐 · 做法 1'],
  )
  assert.deepEqual(
    [...info.reminders[1].sources],
    ['小雨 · 豆腐', '大厨 · 麻婆豆腐 · 做法 1', '大厨 · 麻婆豆腐 · 做法 2'],
  )
  assert.equal(info.byDish.get(1).conflicts.size, 0)
})
test('chef-only dishes use the active recipe name and disappear on removal', () => {
  const party = { orders: [], plan: [] }
  const dishes = [{ id: 2, name: '番茄炒蛋' }]
  const draft = [
    { id: 2, servings: 1, answers: { 忌口: ['少油', '少盐'] }, note: '不要葱' },
  ]
  const info = mealInfo(party, dishes, draft)
  assert.deepEqual(
    info.reminders.map((r) => r.text),
    ['少油', '少盐', '不要葱'],
  )
  assert.equal(info.byDish.size, 0)
  assert.deepEqual([...info.reminders[0].sources], ['大厨 · 番茄炒蛋'])
  assert.equal(mealInfo(party, dishes, []).reminders.length, 0)
})

test('匿名离席记录按点单编号与按菜视图对应', () => {
  const party = {opened: true, orders: [order(4, [], '', ''), order(3, [], '', '')]}
  const names = dinerRows(party, []).map(row => row.name)
  assert.deepEqual(names, ['点单 #4', '点单 #3'])
  assert.deepEqual(names, mealInfo(party, []).byDish.get(1).requests.map(r => r.who))
})
