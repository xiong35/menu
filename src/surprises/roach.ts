import { clamp, mix, type Scene } from './motion'

// One CSS pixel per cell. The beetle-brown wing covers stay still while
// alternating tripods of legs and the two antennae move independently.
const wings = [
  '    #######  ',
  '  ##hhbbbbb##',
  ' #bbaaaaaabb#',
  '#bbacccccbbd#',
  '#ddddddddddd#',
  '#bbabbbbbbbd#',
  ' #bbbbbbbbbb#',
  '  ##ddddddd##',
  '    #######  ',
]
const colors: Record<string, string> = {
  '#': '#281b15',
  d: '#452315',
  b: '#7d411e',
  a: '#ac6133',
  h: '#d58e4b',
  c: '#925128',
}
function pixels(ctx: CanvasRenderingContext2D, step: number) {
  ctx.clearRect(0, 0, 26, 17)
  function dot(x: number, y: number, w = 1, h = 1, color = '#281b15') {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  for (const side of [-1, 1]) {
    const y = (offset: number) => 8 + side * offset
    const stride = (step % 2 ? 1 : -1) * side
    for (let leg = 0; leg < 3; leg++) {
      const x = 5 + leg * 5
      const tip = x + (leg - 1) * 3 + (leg === 1 ? -stride : stride)
      dot(x, y(4))
      dot(Math.min(x, tip), y(5), Math.abs(tip - x) + 1)
      dot(tip, y(6))
      dot(tip + (leg - 1), y(7))
    }
    dot(18, y(2), 2)
    dot(20, y(3), 2)
    dot(22, y(4), 2)
    dot(24, y(step % 3 === 0 ? 4 : 5), 2)
    dot(1, y(2), 2)
  }
  dot(13, 5, 5, 7)
  dot(16, 6, 3, 5)
  dot(14, 6, 3, 4, '#673317')
  dot(15, 6, 1, 1, '#c28045')
  wings.forEach((row, y) =>
    [...row].forEach((cell, x) => {
      if (colors[cell]) dot(2 + x, 4 + y, 1, 1, colors[cell])
    }),
  )
}

export function crawl(layer: HTMLElement): Scene {
  const target = document.createElement('button')
  target.type = 'button'
  target.className = 'roach-target'
  target.setAttribute('aria-label', '踩死蟑螂')
  // Keep a press on the moving target until release. Scrolling still cancels it.
  target.onpointerdown = (event) => target.setPointerCapture(event.pointerId)
  const bug = document.createElement('canvas')
  bug.width = 26
  bug.height = 17
  bug.className = 'pixel-roach'
  target.append(bug)
  layer.append(target)
  const ctx = bug.getContext('2d')!
  const direction = Math.random() < 0.5 ? -1 : 1
  const base = innerHeight * (0.36 + Math.random() * 0.28)
  const turn = Math.random() < 0.5 ? -1 : 1
  const duration = Math.min(7800, 3400 + innerWidth * 2.5)
  let last = -1
  return {
    draw(ms) {
      const t = ms / duration
      if (t >= 1) return false
      // Dash, hesitate with twitching antennae, then change course.
      const first = clamp(t / 0.38)
      const second = clamp((t - 0.49) / 0.51)
      const distance = 0.44 * first + 0.56 * second
      const step = Math.floor(ms / 95)
      if (step !== last) {
        pixels(ctx, step)
        last = step
      }
      const x = mix(
        -24,
        innerWidth + 24,
        direction === 1 ? distance : 1 - distance,
      )
      const y =
        base + turn * (first * 42 - second * 78 + Math.sin(distance * 19) * 4)
      const angle =
        turn * mix(12, -16, clamp((t - 0.42) * 18)) +
        Math.cos(distance * 19) * 6
      target.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%, -50%)`
      bug.style.transform = `scaleX(${direction}) rotate(${angle}deg)`
      return true
    },
  }
}
