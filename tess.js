// 4D view: the n^4 cells drawn as a tesseract (cube within cube, W = nesting depth), linked to the flat board.
const CREAM = '240,235,216', ORANGE = '255,107,53', MINT = '61,220,151', SKY = '110,197,255', GOLD = '255,209,102'
const FONT = '"Chakra Petch", "Zen Kaku Gothic New", sans-serif'
const CUBE_EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]

export function createTesseract(canvas) {
  const g = canvas.getContext('2d')
  const view = { w: 1, h: 1, dpr: 1, yaw: 0.6, pitch: 0.42, over: false, drag: null, last: 0, pts: [] }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    view.w = w; view.h = h; view.dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(w * view.dpr); canvas.height = Math.round(h * view.dpr)
  }

  /** 4D point (each coordinate in -1..1) to the screen. Returns [x, y, depth, scale]. */
  function project(x, y, z, w, wob) {
    // a small rotation in the x-w plane keeps the figure visibly four-dimensional
    const cx = Math.cos(wob), sx = Math.sin(wob)
    const x4 = x * cx - w * sx, w4 = x * sx + w * cx
    const s4 = 2.4 / (2.4 + w4) / 1.714 // W1 is the outer cube
    const X = x4 * s4, Y = y * s4, Z = z * s4
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch)
    const x1 = X * cy + Z * sy, z1 = -X * sy + Z * cy
    const y2 = Y * cp - z1 * sp, z2 = Y * sp + z1 * cp
    const f = 7 / (7 + z2)
    const R = Math.min(view.w, view.h) / 2 / 1.75
    return [view.w / 2 + x1 * f * R, view.h / 2 + y2 * f * R, z2, f * s4 * R]
  }

  /**
   * scene: { geo, board, hover, playing, over, won, hint: { a, b, safes, mines } | null, picked: cell | -1, proven: Set }
   */
  function draw(now, scene) {
    const dt = Math.min(0.1, (now - view.last) / 1000); view.last = now
    if (!view.over && !view.drag) view.yaw += dt * 0.16
    g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0)
    g.clearRect(0, 0, view.w, view.h)
    const { geo, board } = scene
    if (!geo || !board) return
    const n = geo.n, half = (n - 1) / 2
    const wob = 0.16 * Math.sin(now / 2600)
    const norm = (v) => (v - half) / half

    // frame: one cube per W layer, joined at the corners
    const corner = []
    for (let wi = 0; wi < n; wi++) {
      const list = []
      for (let k = 0; k < 8; k++) list.push(project(k & 1 ? 1 : -1, k & 2 ? 1 : -1, k & 4 ? 1 : -1, norm(wi), wob))
      corner.push(list)
    }
    const hw = scene.hover >= 0 ? geo.coords[scene.hover][3] : -1
    g.lineCap = 'round'
    for (let wi = 0; wi < n; wi++) {
      const on = hw >= 0 && Math.abs(wi - hw) <= 1
      g.strokeStyle = `rgba(${on ? GOLD : CREAM},${on ? 0.55 : wi === 0 || wi === n - 1 ? 0.34 : 0.16})`
      g.lineWidth = on ? 1.4 : 1
      g.beginPath()
      for (const [a, b] of CUBE_EDGES) { g.moveTo(corner[wi][a][0], corner[wi][a][1]); g.lineTo(corner[wi][b][0], corner[wi][b][1]) }
      g.stroke()
    }
    g.strokeStyle = `rgba(${CREAM},.2)`; g.lineWidth = 1; g.setLineDash([2, 4])
    g.beginPath()
    for (let k = 0; k < 8; k++) { g.moveTo(corner[0][k][0], corner[0][k][1]); g.lineTo(corner[n - 1][k][0], corner[n - 1][k][1]) }
    g.stroke(); g.setLineDash([])

    // cells
    const pts = view.pts; pts.length = geo.cells
    for (let c = 0; c < geo.cells; c++) {
      const [x, y, z, w] = geo.coords[c]
      const p = project(norm(x), norm(y), norm(z), norm(w), wob)
      pts[c] = { c, x: p[0], y: p[1], d: p[2], s: p[3] }
    }
    const lit = new Uint8Array(geo.cells)
    if (scene.hover >= 0) for (const j of geo.neighbors[scene.hover]) lit[j] = 1

    if (scene.hover >= 0) {
      const h = pts[scene.hover]
      g.strokeStyle = `rgba(${ORANGE},.3)`; g.lineWidth = 1
      g.beginPath()
      for (const j of geo.neighbors[scene.hover]) { g.moveTo(h.x, h.y); g.lineTo(pts[j].x, pts[j].y) }
      g.stroke()
    }

    const hint = scene.hint
    const mark = new Map()
    if (hint) {
      for (const c of hint.safes) mark.set(c, MINT)
      for (const c of hint.mines) mark.set(c, '239,71,111')
      if (hint.b >= 0) mark.set(hint.b, SKY)
      if (hint.a >= 0) mark.set(hint.a, ORANGE)
    }
    if (scene.picked >= 0) mark.set(scene.picked, GOLD)

    const order = pts.slice().sort((p, q) => q.d - p.d)
    const unit = Math.max(1.6, Math.min(view.w, view.h) / (n === 3 ? 70 : 96))
    const pulse = 0.5 + 0.5 * Math.sin(now / 180)
    for (const p of order) {
      const c = p.c, near = Math.max(0.35, Math.min(1, 1.05 - (p.d + 1.5) * 0.22))
      const base = unit * (0.55 + p.s / (Math.min(view.w, view.h) / 2 / 1.75) * 1.1)
      let r = base, color, alpha = near
      const rev = board.revealed[c]
      if (rev === 2) { color = ORANGE; r = base * 1.25 }
      else if (rev === 1) { color = CREAM; r = base * 0.34; alpha = near * (lit[c] ? 0.9 : 0.3) }
      else if (scene.over && !scene.won && board.mines[c]) { color = ORANGE; r = base * 1.05 }
      else if (board.flags[c]) { color = scene.won ? GOLD : scene.proven.has(c) ? SKY : MINT; r = base * 1.15 }
      else { color = lit[c] ? ORANGE : '86,116,178'; r = base * (lit[c] ? 1.15 : 0.9); alpha = near * (lit[c] ? 1 : 0.85) }
      g.fillStyle = `rgba(${color},${alpha})`
      g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill()
      const m = mark.get(c)
      if (m) { g.strokeStyle = `rgba(${m},${0.6 + 0.4 * pulse})`; g.lineWidth = 2; g.beginPath(); g.arc(p.x, p.y, base * 1.5 + 2 + pulse * 1.5, 0, Math.PI * 2); g.stroke() }
    }
    if (scene.hover >= 0) {
      const h = pts[scene.hover]
      g.fillStyle = `rgb(${CREAM})`; g.shadowColor = `rgba(${CREAM},.9)`; g.shadowBlur = 12
      g.beginPath(); g.arc(h.x, h.y, unit * 1.9, 0, Math.PI * 2); g.fill(); g.shadowBlur = 0
    }

    // labels: W on each nested cube, axes on the outer one
    g.textAlign = 'center'; g.textBaseline = 'middle'
    const fs = Math.max(9, Math.round(Math.min(view.w, view.h) / 30))
    g.font = `600 ${fs}px ${FONT}`
    for (const wi of [0, n - 1]) {
      const p = corner[wi][2] // (-1, +1, -1): the lower left corner of the outer and the inner cube
      g.fillStyle = `rgba(${GOLD},${hw >= 0 && Math.abs(wi - hw) <= 1 ? 1 : 0.7})`
      g.fillText(`W${wi + 1}`, p[0] - fs * 0.9, p[1] + fs * 0.7)
    }
    const axis = (k, label, color) => {
      const o = corner[0][0], e = corner[0][k]
      const x = o[0] + (e[0] - o[0]) * 0.5, y = o[1] + (e[1] - o[1]) * 0.5
      g.fillStyle = `rgba(13,19,33,.8)`; g.beginPath(); g.arc(x, y, fs * 0.72, 0, Math.PI * 2); g.fill()
      g.fillStyle = `rgba(${color},.95)`; g.fillText(label, x, y + 1)
    }
    axis(1, 'X', CREAM); axis(2, 'Y', CREAM); axis(4, 'Z', SKY)
  }

  /** Nearest cell to a point of the canvas, or -1. */
  function pick(px, py) {
    let best = -1, bd = 14 * 14, depth = Infinity
    for (const p of view.pts) {
      if (!p) continue
      const d = (p.x - px) ** 2 + (p.y - py) ** 2
      if (d < bd - 1 || (d < bd + 16 && p.d < depth && d < 14 * 14)) { bd = d; best = p.c; depth = p.d }
    }
    return best
  }

  canvas.addEventListener('pointerdown', (e) => {
    view.drag = { x: e.clientX, y: e.clientY, id: e.pointerId }
    canvas.setPointerCapture(e.pointerId)
  })
  canvas.addEventListener('pointermove', (e) => {
    view.over = true
    if (!view.drag) return
    view.yaw += (e.clientX - view.drag.x) * 0.01
    view.pitch = Math.max(-1.3, Math.min(1.3, view.pitch + (e.clientY - view.drag.y) * 0.01))
    view.drag.x = e.clientX; view.drag.y = e.clientY
  })
  const end = () => { view.drag = null }
  canvas.addEventListener('pointerup', end)
  canvas.addEventListener('pointercancel', end)
  canvas.addEventListener('pointerleave', () => { view.over = false })

  return { draw, pick, resize, view }
}
