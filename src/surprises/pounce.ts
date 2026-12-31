import { clamp, mix, type PinPhoto, type Scene } from './motion'
import { drawOrbDoupi, type OrbPhase } from './doupiOrb'

export type DoupiVariant = 'line' | 'orb'

const CELL_W = 240
const CELL_H = 260

function pickVariant(skin: string, forced?: DoupiVariant): DoupiVariant {
  if (forced) return forced
  // classic & pop -> Style 1 (line); draft -> 50/50 random Style 1 (line) or Style 3 (orb)
  if (skin === 'draft') return Math.random() < 0.5 ? 'orb' : 'line'
  return 'line'
}

function createSpark(skin: string, variant: DoupiVariant) {
  const wrap = document.createElement('div')
  wrap.className = 'paw-spark'
  const starFill = variant === 'orb' ? '#D93B32' : '#141414'
  const ringStroke = skin === 'pop' ? '#FF4726' : '#D93B32'
  const accentFill = skin === 'pop' ? '#FFB800' : '#EB862C'
  wrap.innerHTML = `<svg viewBox="0 0 48 48" width="48" height="48" fill="none" aria-hidden="true">
    <circle cx="24" cy="24" r="17" stroke="${ringStroke}" stroke-width="1.25" stroke-dasharray="4.5 4"/>
    <path d="M24 5 L27 21 L43 24 L27 27 L24 43 L21 27 L5 24 L21 21 Z" fill="${starFill}"/>
    <rect x="36.5" y="8.5" width="4.5" height="4.5" transform="rotate(45 38.75 10.75)" fill="${accentFill}"/>
  </svg>`
  return wrap
}

function pickPhoto() {
  const top =
    document.querySelector('.menu-header')?.getBoundingClientRect().bottom ?? 0
  const photos = Array.from(
    document.querySelectorAll<HTMLElement>('.guest [data-menu-photo] > .art'),
  ).filter((el) => {
    const img = el.querySelector('img')
    if (img ? !img.complete || !img.naturalWidth : !el.querySelector('svg'))
      return false
    const r = el.getBoundingClientRect()
    if (
      r.width < 60 ||
      r.left < 0 ||
      r.right > innerWidth ||
      r.top < top + 20 ||
      r.bottom > innerHeight - 125
    )
      return false
    return el
      .closest('article')
      ?.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      )
  })
  return photos[Math.floor(Math.random() * photos.length)]
}

export async function pounce(
  layer: HTMLElement,
  signal: AbortSignal,
  pin: PinPhoto,
  skin = 'classic',
  forced?: DoupiVariant,
): Promise<Scene | undefined> {
  const variant = pickVariant(skin, forced)
  let sheet: HTMLImageElement | null = null
  if (variant === 'line') {
    sheet = new Image()
    sheet.src = (await import('./doupi-line.png?inline')).default
    await sheet.decode()
    if (signal.aborted) return
  }

  const photo = pickPhoto()
  if (!photo) return
  const slot = photo.parentElement!
  const { width: w, height: h, left } = photo.getBoundingClientRect()
  const dir = left + w / 2 < innerWidth / 2 ? 1 : -1
  const size = Math.min(88, Math.max(66, w * 0.72))

  // 2x Retina canvas (240x260) scaled cleanly to CSS size
  const cat = document.createElement('canvas')
  cat.width = CELL_W
  cat.height = CELL_H
  cat.className = 'doupi'
  cat.style.width = size + 'px'
  cat.style.height = (size * CELL_H) / CELL_W + 'px'
  const ctx = cat.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  let pinned = false
  function toss(rect: DOMRect) {
    const dish = document.createElement('div')
    dish.className = 'tossed-dish'
    const width = Math.min(w * 0.83, innerWidth * 0.2, 104)
    const height = (width * h) / w
    const centerY = rect.top + rect.height / 2
    // Anchor to the viewport, including after rotation or a change in browser chrome.
    dish.style.width = width + 'px'
    dish.style.height = height + 'px'
    dish.style[dir === 1 ? 'right' : 'left'] = '16px'
    dish.style.top = `clamp(110px, ${((centerY + 30) / innerHeight) * 100}dvh - ${height / 2}px, 100dvh - ${height + 132}px)`
    dish.style.borderRadius = getComputedStyle(photo!).borderRadius
    dish.append(photo!.cloneNode(true))
    pin(slot.dataset.menuPhoto!, dish)
    pinned = true
    const end = dish.getBoundingClientRect()
    const dx = rect.left + rect.width / 2 - end.left - width / 2
    const dy = centerY - end.top - height / 2
    const frame = (t: number, lift: number, turn: number) => ({
      transform: `translate(${dx * (1 - t)}px, ${dy * (1 - t) - lift}px) rotate(${turn * dir}deg) scale(${mix(w / width, 1, t)})`,
    })
    const landing = frame(1, 0, 344)
    dish.style.transform = landing.transform
    dish.animate(
      [
        frame(0, 0, 0),
        frame(0.48, Math.min(84, rect.top * 0.55), 156),
        frame(0.94, 0, 325),
        frame(0.98, 12, 353),
        landing,
      ],
      { duration: 760, easing: 'ease-out' },
    )
  }

  const spark = createSpark(skin, variant)
  layer.append(cat, spark)

  function drawLineFrame(frameIdx: 0 | 1 | 2, phase: OrbPhase, ms: number) {
    if (!sheet) return
    ctx.clearRect(0, 0, CELL_W, CELL_H)
    ctx.save()
    const tSec = ms / 1000
    let dx = 0
    let dy = 0
    let sx = 1
    let sy = 1
    let rot = 0

    if (phase === 'run') {
      const cycle = tSec * Math.PI * 8.5
      dy = -Math.abs(Math.sin(cycle)) * 14
      rot = Math.sin(cycle) * 0.09
      sx = 1 + Math.cos(cycle) * 0.045
      sy = 1 - Math.cos(cycle) * 0.045
    } else if (phase === 'crouch') {
      dy = 16
      dx = Math.sin(tSec * 44) * 3.5
      sx = 1.09
      sy = 0.8
      rot = 0.04
    } else if (phase === 'leap') {
      const lt = clamp((ms - 740) / 400)
      rot = mix(-0.14, 0.1, lt)
      sx = 1.04
      sy = 0.96
    } else if (phase === 'wave') {
      const wt = ms - 1140
      const settle = clamp(wt / 110)
      const wag = Math.sin((wt / 1000) * Math.PI * 5.2)
      sx = mix(1.08, 1, settle)
      sy = mix(0.92, 1, settle)
      rot = wag * 0.065 * settle
      dy = Math.abs(wag) * -3 * settle
    }

    // Pivot near feet baseline so squash/stretch feels grounded
    ctx.translate(CELL_W / 2 + dx, CELL_H - 28 + dy)
    ctx.rotate(rot)
    ctx.scale(sx, sy)
    ctx.drawImage(
      sheet,
      frameIdx * CELL_W,
      0,
      CELL_W,
      CELL_H,
      -CELL_W / 2,
      -(CELL_H - 28),
      CELL_W,
      CELL_H,
    )
    ctx.restore()
  }

  const impact = 1000
  const arc = (t: number) => 4 * t * (1 - t)
  return {
    draw(ms) {
      if (ms > 2460 || !slot.isConnected) return false
      const rect = slot.getBoundingClientRect()
      if (
        Math.abs(left - rect.left) > 1 ||
        rect.bottom < 0 ||
        rect.top > innerHeight
      )
        return false
      const edge = dir === 1 ? rect.left : rect.right
      const y = rect.top + h * 0.54
      const contact =
        edge +
        dir *
          Math.max(
            0,
            size * 0.48 - Math.min(rect.left, innerWidth - rect.right),
          )
      const ready = contact - dir * size * 0.58
      const rest = rect.left + w / 2
      const approach =
        dir === 1
          ? Math.max(-size, ready - 250)
          : Math.min(innerWidth + size, ready + 250)
      let x = rest
      let lift = 0
      let facing = dir
      let phase: OrbPhase = 'run'
      let frameIdx: 0 | 1 | 2 = 0

      if (ms < 505) {
        const t = ms / 505
        x = mix(approach, ready, t)
        phase = 'run'
        frameIdx = 0
      } else if (ms < 740) {
        x = ready
        phase = 'crouch'
        frameIdx = 0
      } else if (ms < impact + 140) {
        const t = (ms - 740) / 400
        x = mix(ready, rest, t)
        lift = arc(t) * size * 0.49
        phase = 'leap'
        frameIdx = 1
      } else if (ms < 1690) {
        phase = 'wave'
        frameIdx = 2
      } else {
        facing = -dir
        const t = clamp((ms - 1690) / 570)
        x = mix(rest, approach, t * t)
        phase = 'run'
        frameIdx = 0
      }

      if (variant === 'orb') {
        drawOrbDoupi(ctx, phase, ms)
      } else {
        drawLineFrame(frameIdx, phase, ms)
      }

      cat.style.transform = `translate(${x - size / 2}px,${y - size * 0.46 - lift}px) scaleX(${-facing})`
      if (ms < impact) return true
      if (!pinned) toss(rect)
      const age = ms - impact
      const hit = clamp(age / 280)
      spark.style.opacity = String(1 - hit)
      spark.style.transform = `translate(${contact + dir * size * 0.36 - 24}px,${y - size * 0.18 - 24}px) scale(${0.48 + hit * 0.65}) rotate(${hit * 28}deg)`
      return true
    },
  }
}
