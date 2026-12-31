// Vite serves this list as a separate immutable module on the static CDN.
// A slow or offline connection must not block joining a table.
const fallback = ['小', '好奇', '夜行性的', '刚毕业的', '闪闪发光的']

export async function loadAliasPrefixes(): Promise<string[]> {
  let timer: number | undefined
  try {
    return await Promise.race([
      import('../server/alias-prefixes.json').then((module) => module.default),
      new Promise<string[]>((resolve) => {
        timer = window.setTimeout(() => resolve(fallback), 1800)
      }),
    ])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}
