import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'
import {
  aliasLimit,
  groupReceipts,
  guestAlias,
  randomGuestAlias,
  guestCart,
  loadReceipts,
  rememberGuestAlias,
  saveReceipts,
  withReceipt,
} from '../src/guestOrders.ts'

beforeEach(() => {
  const values = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  })
})

const items = [
  { id: 4, answers: { 辣度: ['微辣'], 忌口: ['少油', '少盐'], 备注: [] } },
]
const order = { items, name: '', note: '晚一点到' }
const table = { title: '12月29日 11:30', token: 'table-one' }
const prefixes = JSON.parse(readFileSync(new URL('../server/alias-prefixes.json', import.meta.url), 'utf8'))

test('按邀请链接归并同桌记录，保留顺序，不合并同名饭局或无链接记录', () => {
  const records = ['a', 'b', 'a', undefined, undefined].map((invite, id) => ({
    id, invite, meal: '周末家宴',
  }))
  assert.deepEqual(groupReceipts(records), [
    [records[0], records[2]],
    [records[1]],
    [records[3]],
    [records[4]],
  ])
})

test('从上架菜品的有效食材分配一次昵称，换桌、换菜单和手动改名后仍记住', () => {
  const dishes = [
    { active: false, ingredients: [{ name: '下架食材' }] },
    { active: true, ingredients: [{ name: ' ' }, { name: '姜'.repeat(25) }, { name: '土豆' }] },
  ]
  const alias = guestAlias(dishes, prefixes)
  assert.ok(prefixes.some(p => p + '土豆' === alias))
  assert.equal(guestAlias([], prefixes), alias)
  rememberGuestAlias('  豆皮  ')
  rememberGuestAlias(' ')
  assert.equal(guestAlias(dishes, prefixes), '豆皮')
  const other = randomGuestAlias(dishes, prefixes, '豆皮')
  assert.notEqual(other, '豆皮')
  assert.equal(guestAlias([], prefixes), '豆皮')
  rememberGuestAlias(other)
  assert.equal(guestAlias([], prefixes), other)
  assert.notEqual(randomGuestAlias(dishes, prefixes, other), other)
})

test('词库无重复，随机昵称保留完整食材且不超长，手动昵称也有上限', () => {
  assert.equal(new Set(prefixes).size, 327)
  assert.ok(prefixes.every(p => typeof p === 'string' && p.length && p.trim() === p))
  const name = '豆'.repeat(aliasLimit - 1)
  const dishes = [{ active: true, ingredients: [{ name }, {name: name + '子'}] }]
  const alias = guestAlias(dishes, prefixes)
  assert.equal(alias, '小' + name)
  rememberGuestAlias(alias + '超长')
  assert.equal(guestAlias([], prefixes), alias)
  const other = randomGuestAlias(dishes, prefixes, alias)
  assert.notEqual(other, alias)
  assert.ok(other.length <= aliasLimit)
})

test('菜单无食材时也能分配并记住昵称', () => {
  const alias = guestAlias([], prefixes)
  assert.ok(prefixes.some(p => p + '小葱' === alias))
  assert.equal(guestAlias([{ active: true, ingredients: [{ name: '花生' }] }], prefixes), alias)
})

test('首页和不同邀请链接的购物袋独立，兼容已有草稿', () => {
  localStorage.setItem('bear-menu-v1:', JSON.stringify(items))
  localStorage.setItem('bear-menu-v1::proof', JSON.stringify('a'.repeat(64)))
  const home = guestCart('')
  const invited = guestCart(table.token)
  assert.deepEqual(home.read(), { items, proof: 'a'.repeat(64) })
  const draft = invited.replace(items)
  assert.deepEqual(guestCart(table.token).read(), draft)
  assert.deepEqual(guestCart('table-two').read().items, [])
  assert.notEqual(invited.replace([]).proof, draft.proof)
  assert.deepEqual(home.read().items, items)
})

test('开桌请求丢失响应后刷新重试，沿用首次凭据和返回的邀请链接', async () => {
  const home = guestCart('')
  const draft = home.replace(items)
  const payload = { ...draft, ...order }
  assert.match(payload.proof, /^[a-f0-9]{64}$/)
  await assert.rejects(
    home.submit(
      async () => {
        throw Error('offline')
      },
      null,
      payload,
    ),
    /offline/,
  )
  const retry = guestCart('')
  const result = await retry.submit(
    async (path, body) => {
      assert.equal(path, 'orders')
      assert.deepEqual(body, payload)
      return { id: 1, ...table, duplicate: true }
    },
    null,
    { ...order, ...retry.read() },
  )
  assert.equal(result.token, table.token)
})

test('受邀下单使用已有饭局，回执保留原链接和口味快照', async () => {
  const cart = guestCart(table.token)
  const result = await cart.submit(
    async (path) => {
      assert.equal(path, 'orders/table-one')
      return { id: 2, duplicate: false }
    },
    table,
    { ...order, ...cart.replace(items) },
  )
  const dishes = [{ id: 4, name: '麻婆豆腐' }]
  const history = Array.from({ length: 80 }, (_, i) => ({ id: i + 3 }))
  const next = withReceipt(history, result, order, dishes)
  assert.equal(next.length, 80)
  assert.equal(next.at(-1).id, 81)
  assert.ok(saveReceipts(withReceipt(next, result, order, dishes)))
  const records = loadReceipts()
  assert.equal(records.filter((r) => r.id === 2).length, 1)
  assert.equal(records[0].invite, table.token)
  assert.equal(records[0].meal, table.title)
  assert.deepEqual(records[0].items[0].choices, [
    '辣度：微辣',
    '忌口：少油、少盐',
  ])
  assert.equal('proof' in records[0], false)
})

test('浏览器禁止本地存储时仍可提交，并能识别回执未保存', async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    get() {
      throw Error('blocked')
    },
  })
  const cart = guestCart('')
  const payload = { ...order, ...cart.replace(items) }
  const result = await cart.submit(
    async () => ({ id: 3, ...table }),
    null,
    payload,
  )
  assert.equal(result.id, 3)
  assert.equal(
    saveReceipts(withReceipt(loadReceipts(), result, order, [])),
    false,
  )
})
