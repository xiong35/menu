import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function compare(a, b) {
  return a.localeCompare(b, 'en', { numeric: true })
}

export function checkDescription(body) {
  const text = (body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#.*$/gm, '')
  if (!text.trim()) throw Error('请在 PR 描述中说明改动')
}

export function checkRelease({ version, lock, notes, base, tags = [] }) {
  if (!versionPattern.test(version))
    throw Error('package.json 版本号须为 X.Y.Z')
  if (lock.version !== version || lock.packages?.['']?.version !== version)
    throw Error('请同步更新 package.json 和 package-lock.json 的版本号')
  if (
    base !== undefined &&
    (!versionPattern.test(base) || compare(version, base) <= 0)
  )
    throw Error(`请把版本号升到目标分支的 ${base} 以上`)

  const latest = tags
    .filter((tag) => tag.startsWith('v') && versionPattern.test(tag.slice(1)))
    .map((tag) => tag.slice(1))
    .sort(compare)
    .at(-1)
  if (latest && compare(version, latest) <= 0)
    throw Error(`已有标签 v${latest}，请更新版本和中文说明后发布`)

  if (!notes.has(version)) throw Error(`请新增 docs/releases/${version}.md`)
  const versions = [...notes.keys()].sort(compare)
  if (versions.at(-1) !== version) throw Error('当前版本必须对应最新的更新说明')
  const seen = new Set()
  const sections = []
  for (const v of versions) {
    const body = notes.get(v).trim()
    const bullets = body
      .replace(/<!--[\s\S]*?-->/g, '')
      .split('\n')
      .filter((line) => /^-\s+/.test(line))
      .map((line) => line.slice(1).trim())
    if (
      !bullets.length ||
      bullets.some(
        (line) =>
          !/\p{Script=Han}/u.test(line) ||
          /^(?:待补|待填|待定|TODO|TBD)/i.test(line),
      )
    )
      throw Error(`docs/releases/${v}.md 需要用「- 」列出具体中文改动`)
    const summary = bullets.join('').replace(/\s/g, '')
    if (seen.has(summary)) throw Error(`v${v} 的更新说明与旧版本重复`)
    seen.add(summary)
    if (!latest || compare(v, latest) > 0) sections.unshift({ v, body })
  }
  return sections.length === 1
    ? sections[0].body
    : sections.map(({ v, body }) => `## v${v}\n\n${body}`).join('\n\n')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (file) => readFileSync(file, 'utf8')
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    const event = JSON.parse(read(process.env.GITHUB_EVENT_PATH))
    checkDescription(event.pull_request.body)
  }
  const { version } = JSON.parse(read('package.json'))
  const notes = new Map()
  for (const file of readdirSync('docs/releases')) {
    if (!file.endsWith('.md')) continue
    const v = file.slice(0, -3)
    if (!versionPattern.test(v))
      throw Error(`更新说明文件名应为 X.Y.Z.md，收到 ${file}`)
    notes.set(v, read('docs/releases/' + file))
  }
  const body = checkRelease({
    version,
    notes,
    lock: JSON.parse(read('package-lock.json')),
    base: process.env.RELEASE_BASE,
    tags: process.env.RELEASE_TAGS?.split('\n'),
  })
  console.log(
    process.argv.includes('--notes')
      ? body
      : `v${version} 版本和中文说明检查通过`,
  )
}
