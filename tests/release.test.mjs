import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkDescription, checkRelease } from '../scripts/check-release.mjs'

const version = '1.10.0'
const body = '- 开桌后自动进入新饭局。'
function check(overrides = {}) {
  return checkRelease({
    version,
    lock: { version, packages: { '': { version } } },
    notes: new Map([
      ['1.9.0', '- 可以点菜。'],
      [version, body],
    ]),
    base: '1.9.0',
    tags: ['v1.9.0', 'v1.8.0', 'v2.0.0-preview'],
    ...overrides,
  })
}

test('合并和发布都按数字比较版本，拒绝重复或回退', () => {
  assert.equal(check(), body)
  for (const v of [version, '2.0.0']) {
    assert.throws(() => check({ base: v }), /目标分支/)
    assert.throws(() => check({ tags: ['v' + v] }), /已有标签/)
  }
  assert.throws(() => check({ version: '1.010.0' }), /版本号/)
})

test('锁文件的两处版本都要同步', () => {
  const old = '1.9.0'
  for (const [top, root] of [
    [old, version],
    [version, old],
  ]) {
    const lock = { version: top, packages: { '': { version: root } } }
    assert.throws(() => check({ lock }), /package-lock/)
  }
})

test('更新说明须与版本匹配且包含新的中文改动', () => {
  assert.throws(() => check({ notes: new Map() }), /1\.10\.0\.md/)
  for (const text of [
    '',
    '### 标题',
    '- TODO',
    '- 待补充',
    '- fix',
    '<!--\n- 说明\n-->',
  ]) {
    assert.throws(
      () => check({ notes: new Map([[version, text]]) }),
      /中文改动/,
    )
  }
  const notes = new Map([
    ['1.9.0', body],
    [version, '### 新标题\n' + body],
  ])
  assert.throws(() => check({ notes }), /重复/)
})

test('多次合并后发布，汇总上个正式标签之后的所有说明', () => {
  assert.equal(
    check({ tags: ['v1.8.0'] }),
    '## v1.10.0\n\n' + body + '\n\n## v1.9.0\n\n- 可以点菜。',
  )
})

test('PR 描述不能留空或只保留模板', () => {
  const template = readFileSync('.github/pull_request_template.md', 'utf8')
  for (const text of [null, '  ', template])
    assert.throws(() => checkDescription(text), /PR 描述/)
  checkDescription(template + '\n开桌后自动进入饭局。')
})
