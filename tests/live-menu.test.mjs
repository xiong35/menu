import test from 'node:test'
import assert from 'node:assert/strict'
import { currentMenu, shoppingFor } from '../src/liveMenu.ts'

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
