import test from 'node:test'
import assert from 'node:assert/strict'
import { currentMenu, shoppingFor, dishReview, purchaseChange } from '../src/liveMenu.ts'

test('重复点菜按一道算，顾客取消不影响大厨加菜或调整，暂不做直到恢复自动', () => {
  const order = { items: [{id:1}, {id:2}, {id:3}] }
  const meal = { orders: [order, order], plan: [{id:2, servings:3}, {id:4, servings:1}], excluded:[3] }
  const rows = () => currentMenu(meal, []).map(d => [d.id, d.servings])
  assert.deepEqual(rows(), [[1,1],[2,3],[4,1]])
  meal.orders = []
  assert.deepEqual(rows(), [[2,3],[4,1]])
  meal.orders = [order]
  meal.excluded = []
  meal.plan.shift()
  assert.deepEqual(rows(), [[1,1],[2,1],[3,1],[4,1]])
})

test('换算食材后汇总，适量分列，保留部分购买及移除菜品后的余量', () => {
  const ingredient = (amount,unit='克') => ({name:'排骨',amount,unit})
  const dishes = [{servings:2,ingredients:[ingredient(0.5,'kg')]},
    {servings:1,ingredients:[ingredient(400,'g'),ingredient(null)]}]
  const bought = [{...ingredient(1000),done:true}]
  const {items} = shoppingFor(dishes,bought)
  assert.deepEqual(items,[{...ingredient(1400),bought:1000,done:false},ingredient(null)])
  assert.equal(shoppingFor(dishes.slice(1),bought).extra[0].amount,600)
  assert.equal(shoppingFor([],bought).extra[0].amount,1000)
  assert.equal(shoppingFor(dishes,items).items[0].bought,1000)
})

test('编辑只核对当前菜的决定、点单和全桌留言，忽略无关加菜', () => {
  const meal = {plan: [], excluded: [], orders: [{id: 1, items: [{id: 1, choices: []}]}]}
  const initial = dishReview(meal, 1)
  meal.orders[0].items.push({id: 2})
  meal.plan.push({id: 2, servings: 3})
  assert.deepEqual(dishReview(meal, 1), initial)
  meal.orders[0].items[0].choices.push('少盐')
  assert.notEqual(dishReview(meal, 1).guests, initial.guests)
  meal.orders[0].items.shift()
  const canceled = dishReview(meal, 1)
  assert.notEqual(canceled.guests, initial.guests)
  assert.equal(canceled.decision, initial.decision)
  meal.orders[0].note = '花生过敏'
  assert.notEqual(dishReview(meal, 1).guests, canceled.guests)
  meal.excluded.push(1)
  assert.notEqual(dishReview(meal, 1).decision, initial.decision)
  meal.excluded = []
  meal.plan.push({id: 1, servings: 3})
  const saved = dishReview(meal, 1)
  meal.plan[1].servings = 1
  assert.notEqual(dishReview(meal, 1).decision, saved.decision)
})

test('采购核对实际已买量，区分未买、适量、补买和多买', () => {
  const item = {name: '排骨', unit: '克', amount: 500}
  assert.deepEqual(purchaseChange(item), {...item, done: true, expected: 0})
  assert.equal(purchaseChange({...item, amount:null, done:true}).expected, null)
  assert.equal(purchaseChange({...item, bought:300}).expected, 300)
  assert.equal(purchaseChange({...item, bought:900, done:true}).expected, 900)
})
