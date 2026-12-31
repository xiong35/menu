// 2x Retina (240x260) procedural vector renderer for Orb Doupi ("豆皮球"),
// sharing the exact geometric visual language of the `draft` skin Panda-Orb.

export type OrbPhase = 'run' | 'crouch' | 'leap' | 'wave'

const INK = '#141414'
const ORANGE = '#EB862C'
const CRIMSON = '#D93B32'

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  color: string,
) {
  ctx.save()
  ctx.beginPath()
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outer : inner
    const a = (i * Math.PI) / 4 - Math.PI / 2
    const x = cx + Math.cos(a) * r
    const y = cy + Math.sin(a) * r
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

export function drawOrbDoupi(
  ctx: CanvasRenderingContext2D,
  phase: OrbPhase,
  ms: number,
) {
  ctx.clearRect(0, 0, 240, 260)
  ctx.save()

  const tSec = ms / 1000
  let ox = 120
  let oy = 140
  let sx = 1
  let sy = 1
  let tilt = 0

  if (phase === 'run') {
    const cycle = tSec * Math.PI * 7.5
    oy -= Math.abs(Math.sin(cycle)) * 12
    tilt = -0.13 + Math.sin(cycle) * 0.08
    sx = 1 + Math.cos(cycle * 2) * 0.04
    sy = 1 - Math.cos(cycle * 2) * 0.04
  } else if (phase === 'crouch') {
    oy += 14
    ox += Math.sin(tSec * 42) * 3.5
    sx = 1.12
    sy = 0.84
    tilt = -0.06
  } else if (phase === 'leap') {
    tilt = -0.26
    sx = 1.05
    sy = 0.96
  } else if (phase === 'wave') {
    const bob = Math.sin(tSec * 12)
    oy += bob * 2.2
    tilt = bob * 0.04
  }

  ctx.translate(ox, oy)
  ctx.scale(sx, sy)
  ctx.rotate(tilt)

  // 1. Subtle orbiting dashed targeting ring (same grammar as draft Panda-Orb)
  ctx.save()
  ctx.rotate(tSec * (phase === 'leap' ? 2.4 : 0.65))
  ctx.beginPath()
  ctx.arc(0, 0, 82, 0, Math.PI * 2)
  ctx.strokeStyle = phase === 'crouch' || phase === 'leap' ? '#A8A8A8' : '#CCCCCC'
  ctx.lineWidth = 2
  ctx.setLineDash([28, 9, 8, 9])
  ctx.stroke()
  ctx.restore()

  // Directional targeting pointer or warm amber satellite dot
  if (phase === 'crouch' || phase === 'leap') {
    ctx.beginPath()
    ctx.moveTo(-94, 0)
    ctx.lineTo(-82, -6.5)
    ctx.lineTo(-82, 6.5)
    ctx.closePath()
    ctx.fillStyle = CRIMSON
    ctx.fill()
  } else {
    ctx.beginPath()
    ctx.arc(82, 0, 4.5, 0, Math.PI * 2)
    ctx.fillStyle = ORANGE
    ctx.fill()
  }

  // 2. Expressive minimal tail
  const tailWag = Math.sin(tSec * (phase === 'crouch' ? 22 : 9)) * 7
  ctx.beginPath()
  ctx.moveTo(48, 32)
  ctx.bezierCurveTo(76, 32, 86, 8 + tailWag, 72, -14 + tailWag)
  ctx.strokeStyle = INK
  ctx.lineWidth = 9.5
  ctx.lineCap = 'round'
  ctx.stroke()
  // Orange tip accent on tail
  ctx.beginPath()
  ctx.moveTo(78, 2 + tailWag * 0.6)
  ctx.quadraticCurveTo(80, -7 + tailWag, 72, -14 + tailWag)
  ctx.strokeStyle = ORANGE
  ctx.lineWidth = 5.5
  ctx.lineCap = 'round'
  ctx.stroke()

  // 3. Cat ears (left warm amber-orange, right jet black)
  ctx.lineJoin = 'round'
  ctx.lineWidth = 3.6
  ctx.strokeStyle = INK

  ctx.beginPath()
  ctx.moveTo(-42, -30)
  ctx.lineTo(-48, -68)
  ctx.lineTo(-14, -48)
  ctx.closePath()
  ctx.fillStyle = ORANGE
  ctx.fill()
  ctx.stroke()

  ctx.beginPath()
  ctx.moveTo(14, -48)
  ctx.lineTo(48, -68)
  ctx.lineTo(42, -30)
  ctx.closePath()
  ctx.fillStyle = INK
  ctx.fill()
  ctx.stroke()

  // 4. Pure geometric circular orb body with clipped calico markings
  const R = 54
  ctx.beginPath()
  ctx.arc(0, 0, R, 0, Math.PI * 2)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()

  ctx.save()
  ctx.beginPath()
  ctx.arc(0, 0, R - 1.5, 0, Math.PI * 2)
  ctx.clip()

  // Left amber-orange cheek patch
  ctx.beginPath()
  ctx.moveTo(-56, -30)
  ctx.bezierCurveTo(-34, -56, -12, -56, -8, -14)
  ctx.lineTo(-56, -2)
  ctx.closePath()
  ctx.fillStyle = ORANGE
  ctx.fill()

  // Right amber-orange cheek patch
  ctx.beginPath()
  ctx.moveTo(16, -56)
  ctx.bezierCurveTo(46, -52, 58, -22, 54, 4)
  ctx.lineTo(20, -10)
  ctx.closePath()
  ctx.fillStyle = ORANGE
  ctx.fill()

  // Doupi's unmistakable vertical black nose-bridge mask
  ctx.beginPath()
  ctx.moveTo(-10, -56)
  ctx.lineTo(14, -56)
  ctx.lineTo(12, 12)
  ctx.bezierCurveTo(6, 20, -6, 20, -12, 10)
  ctx.closePath()
  ctx.fillStyle = INK
  ctx.fill()

  // Doupi's signature tiny black chin dot
  ctx.beginPath()
  ctx.arc(-14, 34, 5.5, 0, Math.PI * 2)
  ctx.fillStyle = INK
  ctx.fill()

  ctx.restore()

  // Crisp outer circle stroke
  ctx.beginPath()
  ctx.arc(0, 0, R, 0, Math.PI * 2)
  ctx.strokeStyle = INK
  ctx.lineWidth = 4
  ctx.stroke()

  // 5. Minimalist vertical capsule eyes (matching Skin.tsx draft Panda-Orb!)
  const eyeShift = phase === 'wave' ? 0 : -4
  for (const ex of [-22 + eyeShift, 16 + eyeShift]) {
    roundRect(ctx, ex, -10, 8, 18, 4)
    ctx.fillStyle = '#FFFFFF'
    ctx.fill()
    ctx.strokeStyle = INK
    ctx.lineWidth = 3
    ctx.stroke()
  }

  // 6. Phase-specific animated paws / feet
  if (phase === 'leap') {
    // Outstretched swatting white mitten
    ctx.beginPath()
    ctx.arc(-64, 12, 13, 0, Math.PI * 2)
    ctx.fillStyle = '#FFFFFF'
    ctx.fill()
    ctx.strokeStyle = INK
    ctx.lineWidth = 3.6
    ctx.stroke()
    drawFourPointStar(ctx, -80, -14, 12, 4, CRIMSON)
  } else if (phase === 'wave') {
    // Innocent waving white paw with warm orange pad dot
    const waveAngle = -0.5 + Math.sin(tSec * 16) * 0.34
    ctx.save()
    ctx.translate(-46, 18)
    ctx.rotate(waveAngle)
    ctx.beginPath()
    ctx.arc(-14, -22, 13.5, 0, Math.PI * 2)
    ctx.fillStyle = '#FFFFFF'
    ctx.fill()
    ctx.strokeStyle = INK
    ctx.lineWidth = 3.6
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(-14, -22, 4.5, 0, Math.PI * 2)
    ctx.fillStyle = ORANGE
    ctx.fill()
    ctx.restore()

    // Resting tiny feet
    for (const fx of [-20, 20]) {
      ctx.beginPath()
      ctx.arc(fx, 56, 8.5, 0, Math.PI * 2)
      ctx.fillStyle = '#FFFFFF'
      ctx.fill()
      ctx.strokeStyle = INK
      ctx.lineWidth = 3.4
      ctx.stroke()
    }
  } else {
    // Running or crouching animated feet dots
    const stride = phase === 'run' ? Math.sin(tSec * Math.PI * 7.5) * 14 : 0
    for (const [fx, fy] of [
      [-22 + stride, 56],
      [22 - stride, 56],
    ]) {
      ctx.beginPath()
      ctx.arc(fx, fy, 8.5, 0, Math.PI * 2)
      ctx.fillStyle = '#FFFFFF'
      ctx.fill()
      ctx.strokeStyle = INK
      ctx.lineWidth = 3.4
      ctx.stroke()
    }
  }

  ctx.restore()
}
