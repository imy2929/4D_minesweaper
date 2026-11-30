import { makeGeometry, createBoard, placeMines, openCell, solve, neighborStats, GLOBAL } from './logic.js'
import { audio } from './audio.js'
import { messages } from './i18n.js'
import { createTesseract } from './tess.js'

const LEVELS = {
  b: { n: 3, mines: 8, shields: 2, par: 180, mult: 1, name: 'levelB', dim: '3⁴' },
  a: { n: 4, mines: 36, shields: 2, par: 900, mult: 3, name: 'levelA', dim: '4⁴' },
}
const C = { ink: '#0d1321', panel: '#16213a', tile: '#1f2e4d', cream: '#f0ebd8', orange: '#ff6b35', mint: '#3ddc97', sky: '#6ec5ff', gold: '#ffd166', red: '#ef476f' }
const NUM_COLORS = [C.mint, C.sky, C.gold, C.orange, C.red, '#ff8fb8', '#d9b8ff']
const FONT = '"Chakra Petch", "Zen Kaku Gothic New", sans-serif'
const $ = (id) => document.getElementById(id)

// ---------- Palcade ----------
const palcade = await Palcade.init({ startScreen: true })
const text = await palcade.i18n.create({ messages })
const t = (key, params) => text.t(key, params)
const { save, scores } = palcade.gameservice

// ---------- state ----------
const prefs = { remain: true, muted: false, level: 'b', tutorialSeen: false }
let best = {}
const state = {
  phase: 'title', // title | playing | over
  level: 'b', board: null, geo: null,
  paused: false, started: false, won: false,
  time: 0, score: 0, streak: 0, shields: 0, hintsUsed: 0, hits: 0,
  mode: 'open', hover: -1, cursor: -1, keyboard: false,
  solveCache: null, solvable: true,
  hint: null, hinted: new Set(), rewarded: new Set(),
  probe: null, tutorial: -1, proven: new Set(), same: [],
  msg: { key: 'coachFirst', params: null }, coach: 0,
  result: null, funnelFirst: false,
}
const fx = { reveal: null, flag: null, boom: null, particles: [], floats: [], shake: 0, mineShow: null }
const geos = {}

// ---------- text ----------
function fmtTime(sec) {
  const s = Math.floor(sec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
function setMsg(key, params = null, flash = true) {
  state.msg = { key, params }
  renderMsg()
  if (flash) { const el = $('navi-msg'); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash') }
}
function renderMsg() { $('navi-msg').textContent = hintText() ?? t(state.msg.key, state.msg.params ?? undefined) }
function renderBest() {
  for (const key of ['b', 'a']) {
    const b = best[key]
    $(`best-${key}`).textContent = b ? t('best', { time: fmtTime(b.time), score: b.score.toLocaleString(text.locale) }) : t('noBest')
  }
}
function renderText() {
  document.documentElement.lang = text.locale
  document.title = `4D ${t('logo')}`
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n)
  for (const el of document.querySelectorAll('[data-lang]')) el.classList.toggle('active', el.dataset.lang === text.locale)
  for (const el of document.querySelectorAll('[data-mute]')) el.textContent = t(prefs.muted ? 'soundOff' : 'soundOn')
  $('mode-label').textContent = t(state.mode === 'open' ? 'modeOpen' : 'modeFlag')
  $('mode-btn').classList.toggle('on', state.mode === 'flag')
  $('probe-label').textContent = t('probe')
  if (state.tutorial >= 0) renderTutorial()
  $('probe-btn').classList.toggle('on', !!state.probe)
  canvas.classList.toggle('probing', !!state.probe)
  $('remain-label').textContent = t(prefs.remain ? 'remainOn' : 'remainOff')
  renderBest()
  renderMsg()
  renderInfo()
  if (state.result) renderResult()
}
text.onChange(renderText)

// ---------- HUD ----------
const hudCache = {}
function setHud(id, value, bump = false) {
  if (hudCache[id] === value) return
  hudCache[id] = value
  const el = $(id)
  el.textContent = value
  if (bump) { const p = el.closest('.stat'); p.classList.remove('bump'); void p.offsetWidth; p.classList.add('bump') }
}
const multOf = (streak) => 1 + Math.min(streak, 20) * 0.1
function renderHud() {
  const b = state.board
  if (!b) return
  let flags = 0, boom = 0
  for (let i = 0; i < b.geo.cells; i++) { if (b.revealed[i] === 2) boom++; else if (b.flags[i] && !b.revealed[i]) flags++ }
  setHud('hud-mines', String(b.mineCount - flags - boom), true)
  setHud('hud-time', fmtTime(state.time))
  setHud('hud-score', Math.max(0, Math.round(state.score)).toLocaleString('en-US'), true)
  setHud('hud-mult', `×${multOf(state.streak).toFixed(1)}`, true)
  $('streak-fill').style.width = `${Math.min(state.streak, 20) * 5}%`
  const key = `${state.shields}/${LEVELS[state.level].shields}`
  if (hudCache.shield !== key) {
    hudCache.shield = key
    const el = $('hud-shield'); el.textContent = ''
    for (let i = 0; i < LEVELS[state.level].shields; i++) { const s = document.createElement('i'); if (i >= state.shields) s.className = 'used'; el.append(s) }
  }
}
function renderInfo() {
  const el = $('navi-info'), b = state.board, c = state.hover
  if (!b || c < 0) { el.textContent = ''; return }
  const [x, y, z, w] = b.geo.coords[c]
  let line = t('infoCell', { x: x + 1, y: y + 1, z: z + 1, w: w + 1, n: b.geo.neighbors[c].length })
  if (b.revealed[c] === 1 && b.numbers[c] > 0) {
    const s = neighborStats(b, c)
    line += '\n' + t('infoNumber', { num: b.numbers[c], flags: s.flagged + s.boom, hidden: s.hidden - s.flagged, remaining: s.remaining })
  }
  el.textContent = line
}

// ---------- board layout ----------
const canvas = $('board')
let g = canvas.getContext('2d')
const L = { cs: 20, gap: 10, pad: 16, ox: 0, oy: 0, size: 0, dpr: 1, w: 0, h: 0 }
function layout() {
  const wrap = $('board-wrap'), n = state.geo ? state.geo.n : 3
  L.w = wrap.clientWidth; L.h = wrap.clientHeight
  L.dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.max(1, Math.round(L.w * L.dpr)); canvas.height = Math.max(1, Math.round(L.h * L.dpr))
  const avail = Math.min(L.w, L.h)
  // total = pad + n*n*cs + (n-1)*gap, with gap = 0.5cs, pad = 0.75cs
  L.cs = Math.max(8, Math.floor(avail / (n * n + (n - 1) * 0.5 + 0.75 + 0.2)))
  L.gap = Math.round(L.cs * 0.5); L.pad = Math.round(L.cs * 0.75)
  L.size = L.pad + n * n * L.cs + (n - 1) * L.gap
  L.ox = Math.floor((L.w - L.size) / 2) + L.pad; L.oy = Math.floor((L.h - L.size) / 2) + L.pad
}
function cellRect(c) {
  const n = state.geo.n, [x, y, z, w] = state.geo.coords[c]
  return [L.ox + z * (n * L.cs + L.gap) + x * L.cs, L.oy + w * (n * L.cs + L.gap) + y * L.cs]
}
function cellAt(px, py) {
  if (!state.geo) return -1
  const n = state.geo.n, span = n * L.cs + L.gap
  const fx_ = px - L.ox, fy = py - L.oy
  if (fx_ < 0 || fy < 0) return -1
  const z = Math.floor(fx_ / span), w = Math.floor(fy / span)
  const x = Math.floor((fx_ - z * span) / L.cs), y = Math.floor((fy - w * span) / L.cs)
  if (z >= n || w >= n || x >= n || y >= n) return -1
  return x + n * (y + n * (z + n * w))
}

// ---------- drawing ----------
const easeOutBack = (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2 }
const easeOutCubic = (p) => 1 - (1 - p) ** 3
function drawMine(x, y, s, color) {
  const cx = x + s / 2, cy = y + s / 2, r = s * 0.2
  g.strokeStyle = color; g.fillStyle = color; g.lineWidth = Math.max(1, s * 0.07); g.lineCap = 'round'
  g.beginPath()
  for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.lineTo(cx + Math.cos(a) * r * 1.75, cy + Math.sin(a) * r * 1.75) }
  g.stroke()
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill()
}
function drawFlag(x, y, s, color, p = 1) {
  const bx = x + s * 0.36, top = y + s * 0.2, bottom = y + s * 0.8
  g.save(); g.translate(x + s / 2, bottom); g.scale(p, p); g.translate(-(x + s / 2), -bottom)
  g.strokeStyle = C.cream; g.lineWidth = Math.max(1, s * 0.07); g.lineCap = 'round'
  g.beginPath(); g.moveTo(bx, top); g.lineTo(bx, bottom); g.moveTo(bx - s * 0.12, bottom); g.lineTo(bx + s * 0.2, bottom); g.stroke()
  g.fillStyle = color; g.beginPath(); g.moveTo(bx, top); g.lineTo(bx + s * 0.4, top + s * 0.16); g.lineTo(bx, top + s * 0.34); g.closePath(); g.fill()
  g.restore()
}
function numberFont(s, digits) { return `700 ${Math.round(s * (digits > 1 ? 0.5 : 0.62))}px ${FONT}` }

function draw(now) {
  g.setTransform(L.dpr, 0, 0, L.dpr, 0, 0)
  g.clearRect(0, 0, L.w, L.h)
  const b = state.board
  if (!b) return
  const { geo } = b, n = geo.n, s = L.cs
  if (fx.shake > 0.2) { g.translate((Math.random() - 0.5) * fx.shake, (Math.random() - 0.5) * fx.shake); fx.shake *= 0.88 } else fx.shake = 0

  const hover = state.phase === 'playing' ? state.hover : -1
  const lit = new Uint8Array(geo.cells)
  if (hover >= 0) for (const j of geo.neighbors[hover]) lit[j] = 1
  const litBoards = new Set()
  if (hover >= 0) { const [, , hz, hw] = geo.coords[hover]; for (let dz = -1; dz <= 1; dz++) for (let dw = -1; dw <= 1; dw++) litBoards.add(`${hz + dz},${hw + dw}`) }

  // board frames and axis labels
  g.textAlign = 'center'; g.textBaseline = 'middle'
  const span = n * s + L.gap
  for (let w = 0; w < n; w++) for (let z = 0; z < n; z++) {
    const x = L.ox + z * span, y = L.oy + w * span, on = litBoards.has(`${z},${w}`)
    g.fillStyle = 'rgba(13,19,33,.72)'; g.fillRect(x - 3, y - 3, n * s + 6, n * s + 6)
    g.strokeStyle = on ? 'rgba(240,235,216,.7)' : 'rgba(240,235,216,.22)'; g.lineWidth = on ? 1.5 : 1
    g.strokeRect(x - 3.5, y - 3.5, n * s + 7, n * s + 7)
  }
  g.font = `600 ${Math.max(9, Math.round(s * 0.34))}px ${FONT}`
  for (let k = 0; k < n; k++) {
    g.fillStyle = 'rgba(110,197,255,.85)'; g.fillText(`Z${k + 1}`, L.ox + k * span + (n * s) / 2, L.oy - L.pad * 0.55)
    g.fillStyle = 'rgba(255,209,102,.85)'
    g.save(); g.translate(L.ox - L.pad * 0.55, L.oy + k * span + (n * s) / 2); g.rotate(-Math.PI / 2); g.fillText(`W${k + 1}`, 0, 0); g.restore()
  }

  const over = state.phase === 'over'
  for (let c = 0; c < geo.cells; c++) {
    const [x, y] = cellRect(c)
    const rt = fx.reveal[c]
    let shown = b.revealed[c] && now >= rt
    const p = shown ? Math.min(1, (now - rt) / 240) : 0
    const inset = 1
    if (!shown) {
      // hidden tile
      const fp = fx.flag[c] ? Math.min(1, (now - fx.flag[c]) / 260) : 1
      g.fillStyle = lit[c] ? '#33497a' : C.tile
      g.fillRect(x + inset, y + inset, s - inset * 2, s - inset * 2)
      g.fillStyle = 'rgba(240,235,216,.1)'; g.fillRect(x + inset, y + inset, s - inset * 2, Math.max(1, s * 0.09))
      g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(x + inset, y + s - inset - Math.max(1, s * 0.09), s - inset * 2, Math.max(1, s * 0.09))
      const showMine = over && !state.won && b.mines[c] && !b.revealed[c] && now >= fx.mineShow[c]
      if (b.flags[c] && !b.revealed[c]) {
        const wrong = over && !b.mines[c]
        drawFlag(x, y, s, state.won ? C.gold : state.proven.has(c) ? C.sky : C.mint, easeOutBack(fp))
        if (state.proven.has(c) && !state.won) { g.strokeStyle = C.sky; g.lineWidth = 1.5; g.strokeRect(x + 2.5, y + 2.5, s - 5, s - 5) }
        if (wrong) { g.strokeStyle = C.red; g.lineWidth = 2; g.beginPath(); g.moveTo(x + 4, y + 4); g.lineTo(x + s - 4, y + s - 4); g.moveTo(x + s - 4, y + 4); g.lineTo(x + 4, y + s - 4); g.stroke() }
      } else if (showMine) {
        const mp = Math.min(1, (now - fx.mineShow[c]) / 200)
        g.globalAlpha = mp; drawMine(x, y, s, C.orange); g.globalAlpha = 1
      }
    } else if (b.revealed[c] === 2) {
      g.fillStyle = C.orange; g.fillRect(x + inset, y + inset, s - inset * 2, s - inset * 2)
      drawMine(x, y, s, C.ink)
    } else {
      const e = easeOutBack(p)
      g.save(); g.translate(x + s / 2, y + s / 2); g.scale(0.55 + 0.45 * e, 0.55 + 0.45 * e); g.translate(-(x + s / 2), -(y + s / 2))
      g.fillStyle = lit[c] ? '#1b2944' : '#101a2e'
      g.fillRect(x + inset, y + inset, s - inset * 2, s - inset * 2)
      g.strokeStyle = 'rgba(240,235,216,.07)'; g.lineWidth = 1; g.strokeRect(x + 1.5, y + 1.5, s - 3, s - 3)
      const num = b.numbers[c]
      if (num > 0) {
        const st = neighborStats(b, c)
        const open = st.hidden - st.flagged
        const value = prefs.remain ? st.remaining : num
        const done = open === 0
        let color = NUM_COLORS[Math.min(NUM_COLORS.length, Math.max(1, value)) - 1]
        if (prefs.remain && value < 0) color = C.red
        g.globalAlpha = done ? 0.28 : 1
        if (prefs.remain && value === 0 && !done) {
          // every mine is flagged: ready to open the rest
          g.strokeStyle = C.mint; g.lineWidth = Math.max(1.5, s * 0.08); g.lineCap = 'round'; g.lineJoin = 'round'
          g.beginPath(); g.moveTo(x + s * 0.3, y + s * 0.52); g.lineTo(x + s * 0.45, y + s * 0.66); g.lineTo(x + s * 0.72, y + s * 0.36); g.stroke()
        } else if (!(prefs.remain && value === 0)) {
          const label = String(value)
          g.font = numberFont(s, label.length); g.fillStyle = color
          g.fillText(label, x + s / 2, y + s / 2 + s * 0.04)
        } else {
          g.fillStyle = C.cream; g.beginPath(); g.arc(x + s / 2, y + s / 2, Math.max(1, s * 0.05), 0, Math.PI * 2); g.fill()
        }
        if (prefs.remain && value !== num && !done) {
          // flags or exploded mines were subtracted from this number
          g.globalAlpha = 0.95; g.strokeStyle = C.red; g.lineWidth = Math.max(1.5, s * 0.07); g.lineJoin = 'round'
          const m = Math.max(3, s * 0.13)
          g.strokeRect(x + m, y + m, s - m * 2, s - m * 2)
        }
        g.globalAlpha = 1
      }
      g.restore()
      if (p < 1) { g.fillStyle = `rgba(240,235,216,${0.55 * (1 - p)})`; g.fillRect(x, y, s, s) }
    }
    if (lit[c]) { g.strokeStyle = 'rgba(240,235,216,.5)'; g.lineWidth = 1; g.strokeRect(x + 1.5, y + 1.5, s - 3, s - 3) }
    const bt = fx.boom[c]
    if (bt && now - bt < 500) { const bp = (now - bt) / 500; g.strokeStyle = `rgba(255,107,53,${1 - bp})`; g.lineWidth = 3; g.beginPath(); g.arc(x + s / 2, y + s / 2, s * (0.4 + bp * 2.4), 0, Math.PI * 2); g.stroke() }
  }

  drawHint(now)

  // pair check: remembered "same kind" pairs and the first pick
  g.font = `700 ${Math.max(8, Math.round(s * 0.3))}px ${FONT}`
  state.same.forEach((pair, i) => {
    for (const c of pair) {
      if (b.revealed[c]) continue
      const [x, y] = cellRect(c)
      g.fillStyle = C.gold; g.fillText(`=${i + 1}`, x + s * 0.72, y + s * 0.26)
    }
  })
  if (state.probe && state.probe.first >= 0) {
    const [x, y] = cellRect(state.probe.first), pulse = 0.5 + 0.5 * Math.sin(now / 160)
    g.strokeStyle = C.gold; g.lineWidth = 2.5 + pulse * 1.5; g.strokeRect(x - 1, y - 1, s + 2, s + 2)
  }

  if (hover >= 0) {
    const [x, y] = cellRect(hover)
    g.strokeStyle = C.cream; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, s - 2, s - 2)
  }

  // particles and floating labels
  for (let i = fx.particles.length - 1; i >= 0; i--) {
    const q = fx.particles[i], age = (now - q.t0) / q.life
    if (age >= 1) { fx.particles.splice(i, 1); continue }
    if (age < 0) continue
    const dt = (now - q.t0) / 1000
    g.globalAlpha = 1 - age
    g.fillStyle = q.color
    const px = q.x + q.vx * dt, py = q.y + q.vy * dt + 0.5 * q.g * dt * dt
    g.fillRect(px - q.size / 2, py - q.size / 2, q.size, q.size)
  }
  g.globalAlpha = 1
  for (let i = fx.floats.length - 1; i >= 0; i--) {
    const f = fx.floats[i], age = (now - f.t0) / 1100
    if (age >= 1) { fx.floats.splice(i, 1); continue }
    if (age < 0) continue
    const label = f.params ? t(f.key, f.params) : t(f.key)
    g.font = `700 ${Math.max(13, Math.round(Math.min(22, s * 0.6)))}px ${FONT}`
    const wd = g.measureText(label).width
    const fxp = Math.max(wd / 2 + 4, Math.min(L.w - wd / 2 - 4, f.x)), fyp = Math.max(14, f.y - 10 - easeOutCubic(age) * 34)
    g.globalAlpha = age < 0.7 ? 1 : 1 - (age - 0.7) / 0.3
    g.lineWidth = 4; g.strokeStyle = 'rgba(13,19,33,.9)'; g.lineJoin = 'round'; g.strokeText(label, fxp, fyp)
    g.fillStyle = f.color; g.fillText(label, fxp, fyp)
  }
  g.globalAlpha = 1
}

function drawHint(now) {
  const h = state.hint
  if (!h) return
  const s = L.cs, pulse = 0.55 + 0.45 * Math.sin(now / 180)
  const ring = (c, color, tag) => {
    const [x, y] = cellRect(c)
    g.strokeStyle = color; g.lineWidth = 2.5 + pulse; g.strokeRect(x - 1, y - 1, s + 2, s + 2)
    if (tag) {
      const r = Math.max(7, s * 0.26)
      g.fillStyle = color; g.beginPath(); g.arc(x + s, y, r, 0, Math.PI * 2); g.fill()
      g.fillStyle = C.ink; g.font = `700 ${Math.round(r * 1.4)}px ${FONT}`; g.fillText(tag, x + s, y + r * 0.1)
    }
  }
  const fill = (cells, color, alpha) => {
    for (const c of cells) {
      if (state.board.revealed[c]) continue
      const [x, y] = cellRect(c)
      g.globalAlpha = alpha; g.fillStyle = color; g.fillRect(x + 2, y + 2, s - 4, s - 4); g.globalAlpha = 1
    }
  }
  const dashed = (cells, color, inset = 2) => {
    g.setLineDash([3, 3]); g.strokeStyle = color; g.lineWidth = 1.5
    for (const c of cells) { const [x, y] = cellRect(c); g.strokeRect(x + inset + .5, y + inset + .5, s - inset * 2 - 1, s - inset * 2 - 1) }
    g.setLineDash([])
  }
  if (h.kind === 'wrong') { for (const c of h.cells) ring(c, C.red) ; return }
  if (h.kind !== 'step') return
  const st = h.step
  if (h.stage >= 2) {
    dashed(st.scopeA, C.orange)
    if (st.rule === 'pair') dashed(st.scopeB, C.sky, Math.max(4, Math.round(s * 0.16)))
    fill(st.safes, C.mint, 0.3 + 0.3 * pulse)
    fill(st.mines.filter((c) => !state.board.flags[c]), C.red, 0.3 + 0.3 * pulse)
  }
  if (st.a !== GLOBAL) ring(st.a, C.orange, 'A')
  if (st.rule === 'pair' && st.b !== GLOBAL) ring(st.b, C.sky, 'B')
}

// ---------- 4D view ----------
const tess = createTesseract($('tess'))
function drawTess(now) {
  const h = state.hint
  let hint = null
  if (h && h.kind === 'step') hint = { a: h.step.a, b: h.step.rule === 'pair' ? h.step.b : -1, safes: h.stage >= 2 ? h.step.safes : [], mines: h.stage >= 2 ? h.step.mines : [] }
  else if (h && h.kind === 'wrong') hint = { a: -1, b: -1, safes: [], mines: h.cells }
  tess.draw(now, {
    geo: state.geo, board: state.board, hover: state.phase === 'playing' ? state.hover : -1,
    over: state.phase === 'over', won: state.won, hint, picked: state.probe ? state.probe.first : -1, proven: state.proven,
  })
}
$('tess').addEventListener('pointermove', (e) => {
  if (state.phase !== 'playing' || tess.view.drag) return
  const r = e.currentTarget.getBoundingClientRect()
  state.keyboard = true // keep the highlight when the pointer leaves the flat board
  setHover(tess.pick(e.clientX - r.left, e.clientY - r.top))
})

// ---------- effects ----------
function burst(c, color, count = 8, power = 1) {
  const [x, y] = cellRect(c), now = performance.now()
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, v = (40 + Math.random() * 120) * power
    fx.particles.push({ x: x + L.cs / 2, y: y + L.cs / 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, g: 260, size: 2 + Math.random() * 3, color, t0: now, life: 450 + Math.random() * 450 })
  }
  if (fx.particles.length > 600) fx.particles.splice(0, fx.particles.length - 600)
}
function floatAt(c, key, params, color, delay = 0) {
  const [x, y] = cellRect(c)
  fx.floats.push({ x: x + L.cs / 2, y, key, params, color, t0: performance.now() + delay })
}
function banner(label) {
  const el = $('banner'); el.textContent = label
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show')
}

// ---------- game flow ----------
function getSolve() {
  if (!state.solveCache) state.solveCache = solve(state.board, { mines: [...state.proven] })
  return state.solveCache
}
function addScore(pts) { state.score = Math.max(0, state.score + pts) }
function bumpStreak() {
  state.streak++
  if (state.streak % 5 === 0 && state.streak <= 20) {
    banner(t('bannerStreak', { mult: multOf(state.streak).toFixed(1) }))
    audio.chime([5, 7, 9, 12], { gap: 0.06, gain: 0.35 })
  }
}
function clearHint() { if (state.hint) { state.hint = null; renderMsg() } }

function setupGame(level) {
  const cfg = LEVELS[level]
  state.level = level
  state.geo = geos[cfg.n] ??= makeGeometry(cfg.n)
  state.board = createBoard(state.geo, cfg.mines)
  Object.assign(state, {
    phase: 'playing', paused: false, started: false, won: false, time: 0, score: 0, streak: 0,
    shields: cfg.shields, hintsUsed: 0, hits: 0, hover: -1, cursor: -1, keyboard: false,
    solveCache: null, hint: null, result: null, coach: 0, probe: null,
  })
  state.hinted = new Set(); state.rewarded = new Set(); state.proven = new Set(); state.same = []
  const cells = state.geo.cells
  fx.reveal = new Float64Array(cells); fx.flag = new Float64Array(cells); fx.boom = new Float64Array(cells); fx.mineShow = new Float64Array(cells)
  fx.particles.length = 0; fx.floats.length = 0; fx.shake = 0
  for (const k of Object.keys(hudCache)) delete hudCache[k]
  $('title').hidden = true; $('game').hidden = false; $('result').hidden = true; $('pause').hidden = true; $('unpeek').hidden = true
  document.body.classList.add('playing')
  layout(); tess.resize()
  setMsg('coachFirst', null, false)
  renderText(); renderHud()
  audio.setScene('play')
}

let starting = false, playOpen = false
async function closePlay() {
  if (!playOpen) return
  playOpen = false
  await palcade.gameservice.finish()
}
async function startGame(level) {
  if (starting) return
  starting = true
  try {
    audio.unlock()
    await closePlay()
    await palcade.gameservice.start()
    playOpen = true
    setupGame(level)
    if (prefs.tutorialSeen !== TUT_VERSION) openTutorial()
    palcade.world.analytics.logOnboardingFunnelStep(2, 'Started a round')
  } finally { starting = false }
}

function playOpenSounds(opened) {
  const maxDepth = opened[opened.length - 1][1]
  const base = Math.min(4, Math.floor(state.streak / 4))
  const notes = Math.min(10, maxDepth + 1 + Math.min(6, Math.floor(opened.length / 6)))
  for (let i = 0; i < notes; i++) audio.note(base + i, { delay: i * 0.045, gain: 0.34 - i * 0.012 })
}

/** Opens safe cells; returns the number of cells opened. */
function revealSafe(cell) {
  const opened = openCell(state.board, cell)
  if (!opened.length) return 0
  const now = performance.now()
  for (const [c, d] of opened) { fx.reveal[c] = now + d * 34; fx.flag[c] = 0 }
  state.solveCache = null
  playOpenSounds(opened)
  return opened.length
}

function hitMine(cell) {
  const b = state.board, now = performance.now()
  state.hits++; state.streak = 0
  fx.boom[cell] = now; fx.shake = 14
  burst(cell, C.orange, 26, 1.6); burst(cell, C.cream, 10, 1.2)
  audio.play('boom')
  if (state.shields > 0) {
    state.shields--
    b.revealed[cell] = 2; b.flags[cell] = 0; fx.reveal[cell] = now
    state.solveCache = null
    addScore(-200)
    audio.play('shield', { delay: 0.12 })
    floatAt(cell, 'floatShield', null, C.sky)
    setMsg('msgShield', { n: state.shields })
    return false
  }
  b.revealed[cell] = 2; fx.reveal[cell] = now
  endGame(false, cell)
  return true
}

function firstOpen(cell) {
  const res = placeMines(state.board, cell, Math.random)
  state.started = true; state.solvable = res.solvable
  const count = revealSafe(cell)
  addScore(count * 5)
  setMsg(res.solvable ? 'coachGenerated' : 'coachGeneratedHard')
  if (!state.funnelFirst) { state.funnelFirst = true; palcade.world.analytics.logOnboardingFunnelStep(3, 'Opened the first cell') }
}

/** Opens a list of hidden cells as one player action. */
function openAction(cells, anchor) {
  const b = state.board
  if (!b.placed) { firstOpen(cells[0]); afterAction(); return }
  const sol = getSolve()
  const logical = cells.every((c) => sol.status[c] === 1)
  const forced = !logical && !sol.steps.length
  const assisted = cells.some((c) => state.hinted.has(c))
  let opened = 0, lost = false, hit = false
  for (const c of cells) {
    if (b.revealed[c]) continue
    if (b.mines[c]) { hit = true; if (hitMine(c)) { lost = true; break } continue }
    opened += revealSafe(c)
  }
  if (lost) return
  if (opened) {
    if (hit) {
      addScore(opened * 5)
    } else if (logical && !assisted) {
      bumpStreak()
      const pts = Math.round((50 + (opened - 1) * 5) * multOf(state.streak))
      addScore(pts); floatAt(anchor, 'floatLogic', { pts }, C.mint); burst(anchor, C.mint, 6)
      if (state.coach === 0) { state.coach = 1; setMsg('coachFlag') }
    } else if (logical) {
      addScore(10 + (opened - 1) * 5)
    } else {
      const pts = 10 + (opened - 1) * 5
      addScore(pts); floatAt(anchor, 'floatLucky', { pts }, C.gold)
      if (forced) setMsg('msgForced'); else { state.streak = 0; setMsg('msgLucky') }
    }
  }
  afterAction()
}

function afterAction() {
  clearHint()
  renderHud(); renderInfo()
  if (state.phase === 'playing' && state.board.placed && state.board.safeLeft === 0) endGame(true)
}

function toggleFlag(cell, quiet = false) {
  const b = state.board
  if (b.revealed[cell] || !b.placed) { if (!quiet) audio.deny(); return }
  if (state.proven.has(cell)) { if (!quiet) { audio.deny(); setMsg('msgProven') } return }
  b.flags[cell] ^= 1
  if (b.flags[cell]) {
    fx.flag[cell] = performance.now()
    if (!quiet) audio.play('flag')
    if (getSolve().status[cell] === 2 && !state.rewarded.has(cell) && !state.hinted.has(cell)) {
      state.rewarded.add(cell)
      bumpStreak()
      const pts = Math.round(30 * multOf(state.streak))
      addScore(pts); floatAt(cell, 'floatProof', { pts }, C.mint); burst(cell, C.mint, 5)
      audio.note(6 + Math.min(6, Math.floor(state.streak / 3)), { delay: 0.05, gain: 0.3 })
    }
  } else if (!quiet) audio.play('flag', { rate: 0.75, gain: 0.7 })
  if (state.hint && state.hint.kind !== 'step') clearHint()
  else if (state.hint && state.hint.stage >= 2 && !state.hint.step.safes.length && state.hint.step.mines.every((c) => b.flags[c])) clearHint()
  renderHud(); renderInfo()
}

function chord(cell) {
  const b = state.board
  if (b.revealed[cell] !== 1 || b.numbers[cell] === 0) return
  const st = neighborStats(b, cell)
  const rest = b.geo.neighbors[cell].filter((j) => !b.revealed[j] && !b.flags[j])
  if (!rest.length) return
  if (st.remaining === 0) { openAction(rest, cell); return }
  if (st.remaining === rest.length) {
    audio.play('flag')
    rest.forEach((j) => toggleFlag(j, true))
    return
  }
  audio.deny(); fx.shake = 3
  setMsg('msgChordNo', { flags: st.flagged + st.boom, hidden: rest.length, remaining: st.remaining })
}

function act(cell, secondary) {
  if (state.phase !== 'playing' || state.paused || state.tutorial >= 0 || cell < 0) return
  audio.unlock()
  const b = state.board
  if (state.probe) { probePick(cell); return }
  if (b.revealed[cell]) { chord(cell); return }
  // left = open and right = flag; Q swaps the two
  const wantFlag = (state.mode === 'flag') !== secondary
  if (wantFlag && !b.placed) { audio.deny(); setMsg('coachFirst'); return }
  if (wantFlag) { toggleFlag(cell); return }
  if (b.flags[cell]) { audio.deny(); setMsg('msgFlagged'); return }
  openAction([cell], cell)
}

// ---------- how to play (3 pages) ----------
const TUT_VERSION = 2 // raise when the rules explained here change, so the dialog opens once more
const TUT = [
  { title: 'tut1Title', lines: ['tut1a', 'tut1b', 'tut1c'] },
  { title: 'tut2Title', lines: ['tut2a', 'tut2b', 'tut2d'], warn: 'tut2c' },
  { title: 'tut3Title', lines: ['tut3a', 'tut3b', 'tut3c'] },
]
function openTutorial() {
  state.tutorial = 0; state.probe = null
  $('tutorial').hidden = false
  renderText()
}
function closeTutorial() {
  state.tutorial = -1
  $('tutorial').hidden = true
  if (prefs.tutorialSeen !== TUT_VERSION) { prefs.tutorialSeen = TUT_VERSION; savePrefs() }
}
function stepTutorial(d) {
  const next = state.tutorial + d
  audio.click()
  if (next >= TUT.length) { closeTutorial(); return }
  if (next < 0) return
  state.tutorial = next
  renderTutorial()
}
function renderTutorial() {
  const page = TUT[state.tutorial]
  $('tut-step').textContent = t('tutStep', { n: state.tutorial + 1, total: TUT.length })
  $('tut-title').textContent = t(page.title)
  const body = $('tut-body'); body.textContent = ''
  for (const key of page.lines) { const li = document.createElement('li'); li.textContent = t(key); body.append(li) }
  const warn = $('tut-warn'); warn.hidden = !page.warn
  if (page.warn) { warn.textContent = ''; const b = document.createElement('b'); b.textContent = t('tutWarn'); warn.append(b, document.createTextNode(t(page.warn))) }
  $('tut-back').style.visibility = state.tutorial === 0 ? 'hidden' : 'visible'
  const last = state.tutorial === TUT.length - 1
  $('tut-next').textContent = t(last ? (state.phase === 'playing' ? 'tutDone' : 'tutClose') : 'tutNext')
  ;[...$('tut-dots').children].forEach((el, i) => el.classList.toggle('on', i === state.tutorial))
}
function drawTutorial(now) {
  const cv = $('tut-canvas'), W = cv.width, H = cv.height, saved = g
  g = cv.getContext('2d')
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H)
  g.textAlign = 'center'; g.textBaseline = 'middle'
  const tile = (x, y, s, open, lit) => {
    g.fillStyle = open ? '#101a2e' : lit ? '#33497a' : C.tile; g.fillRect(x + 2, y + 2, s - 4, s - 4)
    if (!open) { g.fillStyle = 'rgba(240,235,216,.1)'; g.fillRect(x + 2, y + 2, s - 4, s * 0.09) }
  }
  const num = (x, y, s, v, color) => { g.font = numberFont(s, 1); g.fillStyle = color; g.fillText(String(v), x + s / 2, y + s / 2 + s * 0.04) }
  const shield = (x, y, s, on) => {
    g.fillStyle = on ? C.sky : 'rgba(240,235,216,.18)'
    g.beginPath(); g.moveTo(x, y - s); g.lineTo(x + s * 0.8, y - s * 0.62); g.lineTo(x + s * 0.8, y + s * 0.1); g.lineTo(x, y + s); g.lineTo(x - s * 0.8, y + s * 0.1); g.lineTo(x - s * 0.8, y - s * 0.62); g.closePath(); g.fill()
  }
  const ring = (x, y, s, color, w = 4) => { g.strokeStyle = color; g.lineWidth = w; g.strokeRect(x, y, s, s) }
  const cyc = (now % 4800) / 4800
  if (state.tutorial === 0) {
    // a mine is stepped on: one of the two shields takes the hit
    const s = 84, x = 110, y = H / 2 - s / 2, hit = cyc > 0.45
    tile(x, y, s, false, !hit)
    if (hit) { g.fillStyle = C.orange; g.fillRect(x + 2, y + 2, s - 4, s - 4); drawMine(x, y, s, C.ink) }
    else { ring(x + 3, y + 3, s - 6, C.cream, 3) }
    if (hit && cyc < 0.6) { const p = (cyc - 0.45) / 0.15; g.strokeStyle = `rgba(255,107,53,${1 - p})`; g.lineWidth = 5; g.beginPath(); g.arc(x + s / 2, y + s / 2, s * (0.5 + p), 0, Math.PI * 2); g.stroke() }
    g.strokeStyle = 'rgba(240,235,216,.5)'; g.lineWidth = 3; g.beginPath(); g.moveTo(240, H / 2); g.lineTo(330, H / 2); g.moveTo(314, H / 2 - 12); g.lineTo(330, H / 2); g.lineTo(314, H / 2 + 12); g.stroke()
    shield(420, H / 2, 44, true); shield(530, H / 2, 44, !hit)
  } else if (state.tutorial === 1) {
    // two picked cells -> the safe one opens, the mine gets a confirmed flag
    const s = 84, y = H / 2 - s / 2, xa = 150, xb = 406, pulse = 0.5 + 0.5 * Math.sin(now / 160)
    const c3 = (now % 7200) / 7200, fail = c3 > 0.66, done = !fail && c3 > 0.33, cyc = fail || done ? 1 : c3 / 0.33 * 0.5
    tile(xa, y, s, done, false); tile(xb, y, s, false, false)
    if (fail) {
      // same kind: failure, a shield is lost
      const cross = (x) => { ring(x, y, s, C.red, 5); g.strokeStyle = C.red; g.lineWidth = 7; g.lineCap = 'round'; g.beginPath(); g.moveTo(x + 24, y + 24); g.lineTo(x + s - 24, y + s - 24); g.moveTo(x + s - 24, y + 24); g.lineTo(x + 24, y + s - 24); g.stroke() }
      cross(xa); cross(xb)
      g.font = `700 40px ${FONT}`; g.fillStyle = C.red; g.fillText('=', (xa + s + xb) / 2, H / 2)
      shield((xa + s + xb) / 2 - 26, y + s + 34, 18, true); shield((xa + s + xb) / 2 + 26, y + s + 34, 18, pulse > 0.5 && c3 < 0.75)
    } else if (done) {
      num(xa, y, s, 3, C.gold); drawFlag(xb, y, s, C.sky); ring(xb + 5, y + 5, s - 10, C.sky, 3)
    } else {
      ring(xa, y, s, C.gold, 3 + pulse * 3); if (cyc > 0.2) ring(xb, y, s, C.gold, 3 + pulse * 3)
      g.font = `700 44px ${FONT}`; g.fillStyle = C.gold; g.fillText('?', xa + s / 2, y + s / 2); if (cyc > 0.2) g.fillText('?', xb + s / 2, y + s / 2)
    }
    if (!fail) { g.strokeStyle = `rgba(255,209,102,${cyc > 0.2 ? 0.8 : 0.2})`; g.lineWidth = 3; g.setLineDash([8, 8]); g.beginPath(); g.moveTo(xa + s + 10, H / 2); g.lineTo(xb - 10, H / 2); g.stroke(); g.setLineDash([]) }
  } else {
    // three boards side by side: A and B show the same number, B reaches one board further
    const s = 50, gap = 26, ox = (W - (9 * s + 2 * gap)) / 2, oy = (H - 3 * s) / 2 + 8
    const at = (x, y, z) => [ox + z * (3 * s + gap) + x * s, oy + y * s]
    const stage = Math.floor(cyc * 4)
    g.font = `600 18px ${FONT}`
    for (let z = 0; z < 3; z++) {
      g.font = `600 18px ${FONT}`; g.fillStyle = 'rgba(110,197,255,.85)'; g.fillText(`Z${z + 1}`, ox + z * (3 * s + gap) + 1.5 * s, oy - 18)
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
        const [px, py] = at(x, y, z)
        tile(px, py, s, x === 0, false)
        if (x === 0 && y === 1 && z < 2) num(px, py, s, 2, C.sky)
        const inA = x === 1 && z <= 1, inB = x === 1
        g.setLineDash([5, 5]); g.lineWidth = 2.5
        if (stage >= 1 && inA) { g.strokeStyle = C.orange; g.strokeRect(px + 5, py + 5, s - 10, s - 10) }
        if (stage >= 2 && inB) { g.strokeStyle = C.sky; g.strokeRect(px + 10, py + 10, s - 20, s - 20) }
        g.setLineDash([])
        if (stage >= 3 && inB && !inA) { g.fillStyle = `rgba(61,220,151,${0.45 + 0.25 * Math.sin(now / 160)})`; g.fillRect(px + 4, py + 4, s - 8, s - 8) }
      }
    }
    const tag = (x, y, z, label, color) => {
      const [px, py] = at(x, y, z)
      ring(px + 1, py + 1, s - 2, color, 4)
      g.fillStyle = color; g.beginPath(); g.arc(px + s, py, 14, 0, Math.PI * 2); g.fill()
      g.fillStyle = C.ink; g.font = `700 18px ${FONT}`; g.fillText(label, px + s, py + 1)
    }
    tag(0, 1, 0, 'A', C.orange); tag(0, 1, 1, 'B', C.sky)
    if (stage >= 3) { const [px, py] = at(1, 2, 2); g.font = `700 20px ${FONT}`; g.fillStyle = C.mint; g.fillText(t('tutSafe'), px + s / 2, py + s + 20) }
  }
  g = saved
}

// ---------- pair check ----------
function toggleProbe() {
  if (state.phase !== 'playing' || state.paused) return
  audio.unlock()
  if (state.probe) { state.probe = null; audio.click(); setMsg('probeCancel'); renderText(); return }
  if (!state.board.placed) { audio.deny(); setMsg('probeNeedStart'); return }
  clearHint()
  state.probe = { first: -1 }
  audio.play('hint', { rate: 1.1 })
  setMsg('probePick1'); renderText()
}
function probePick(cell) {
  const b = state.board, p = state.probe
  if (b.revealed[cell] || state.proven.has(cell)) { audio.deny(); setMsg('probeBad'); return }
  if (p.first < 0) { p.first = cell; audio.note(5, { gain: 0.3 }); setMsg('probePick2'); return }
  if (p.first === cell) { p.first = -1; audio.click(); setMsg('probePick1'); return }
  const a = p.first
  state.probe = null
  if (b.mines[a] !== b.mines[cell]) {
    const mine = b.mines[a] ? a : cell, safe = b.mines[a] ? cell : a
    b.flags[mine] = 1; fx.flag[mine] = performance.now()
    state.proven.add(mine); state.hinted.add(mine)
    state.same = state.same.filter((q) => !q.includes(mine) && !q.includes(safe))
    const opened = revealSafe(safe)
    state.solveCache = null
    addScore(opened * 5)
    floatAt(safe, 'floatProbeSafe', null, C.mint); floatAt(mine, 'floatProbeMine', null, C.orange)
    burst(safe, C.mint, 10); burst(mine, C.gold, 10)
    audio.play('flag', { delay: 0.1 }); audio.chime([4, 7, 9], { gap: 0.07, gain: 0.3 })
    setMsg('probeHit')
  } else {
    // not a mine + safe pair: a failure, the same as stepping on a mine
    state.same.push([a, cell])
    floatAt(a, 'floatProbeSame', null, C.gold); floatAt(cell, 'floatProbeSame', null, C.gold)
    state.hits++; state.streak = 0
    const now = performance.now()
    fx.boom[a] = now; fx.boom[cell] = now; fx.shake = 14
    burst(a, C.orange, 18, 1.4); burst(cell, C.orange, 18, 1.4)
    audio.play('boom')
    if (state.shields > 0) {
      state.shields--
      addScore(-200)
      audio.play('shield', { delay: 0.12 })
      floatAt(cell, 'floatShield', null, C.sky, 250)
      setMsg('probeSame', { n: state.shields })
    } else {
      renderText()
      endGame(false)
      return
    }
  }
  renderText(); renderHud(); renderInfo()
  if (b.safeLeft === 0) endGame(true)
}

/** Middle click: enter pair-check mode (the clicked cell becomes the first pick), or leave it. */
function middleProbe(cell) {
  if (state.phase !== 'playing' || state.paused || state.tutorial >= 0) return
  const was = !!state.probe
  toggleProbe()
  if (!was && state.probe && cell >= 0 && !state.board.revealed[cell] && !state.proven.has(cell)) probePick(cell)
}

// ---------- hints ----------
function findHint() {
  const b = state.board, sol = getSolve()
  const wrong = []
  for (let i = 0; i < b.geo.cells; i++) if (b.flags[i] && !b.revealed[i] && sol.status[i] === 1) wrong.push(i)
  if (wrong.length) return { kind: 'wrong', cells: wrong, stage: 2 }
  const pending = sol.steps.filter((s) => s.safes.some((c) => !b.revealed[c]) || s.mines.some((c) => !b.flags[c]))
  if (!pending.length) return { kind: 'none', stage: 1 }
  const round = pending[0].round
  const rank = (s) => (s.safes.length ? 0 : 10) + (s.rule === 'single' ? 0 : 3) + (s.a === GLOBAL || s.b === GLOBAL ? 2 : 0) + s.scopeA.length * 0.01
  const step = pending.filter((s) => s.round === round).sort((p, q) => rank(p) - rank(q))[0]
  return { kind: 'step', step, stage: 1 }
}
function hintText() {
  const h = state.hint
  if (!h) return null
  if (h.kind === 'wrong') return t('hintWrongFlag')
  if (h.kind === 'none') return t(h.stage === 1 ? 'hintNone' : 'hintScanned')
  const s = h.step
  const A = s.a === GLOBAL ? t('hintBoard') : 'A', B = s.b === GLOBAL ? t('hintBoard') : 'B'
  if (h.stage === 1) {
    if (s.rule === 'single') return s.a === GLOBAL ? t('hintFocusBoard') : t('hintFocus1', { A })
    return t('hintFocus2', { A, B })
  }
  if (s.rule === 'single') return s.safes.length ? t('hintSingleSafe', { A, k: s.safes.length }) : t('hintSingleMine', { A, c: s.ca, k: s.mines.length })
  if (!s.mines.length) return t('hintSubset', { A, B, c: s.ca, k: s.safes.length })
  const params = { A, B, ca: s.ca, cb: s.cb, d: s.ca - s.cb, k: s.mines.length }
  return s.safes.length ? t('hintDiffBoth', params) : t('hintDiffMine', params)
}
function useHint() {
  if (state.phase !== 'playing' || state.paused) return
  audio.unlock()
  const b = state.board
  if (state.probe) { state.probe = null; renderText() }
  if (!b.placed) { audio.play('hint'); setMsg('hintStart'); return }
  const h = state.hint
  const charge = (pts, cell) => {
    addScore(-pts); state.hintsUsed++
    if (cell >= 0) floatAt(cell, 'hintCost', { pts }, C.gold)
  }
  if (!h) {
    state.hint = findHint()
    if (state.hint.kind === 'step') charge(20, state.hint.step.a === GLOBAL ? state.hint.step.scopeA[0] : state.hint.step.a)
    audio.play('hint')
  } else if (h.kind === 'step' && h.stage === 1) {
    h.stage = 2
    for (const c of h.step.safes) state.hinted.add(c)
    for (const c of h.step.mines) state.hinted.add(c)
    charge(60, h.step.a === GLOBAL ? h.step.scopeA[0] : h.step.a)
    audio.play('hint', { rate: 1.2 })
  } else if (h.kind === 'none' && h.stage === 1) {
    // free scan: open the most informative safe cell
    let pick = -1, bestNum = 99
    for (let i = 0; i < b.geo.cells; i++) {
      if (b.revealed[i] || b.mines[i]) continue
      const v = b.numbers[i] + Math.random() * 0.5
      if (v < bestNum) { bestNum = v; pick = i }
    }
    if (pick >= 0) {
      b.flags[pick] = 0
      revealSafe(pick); floatAt(pick, 'floatScan', null, C.sky); burst(pick, C.sky, 10)
      state.hintsUsed++
      state.hint = { kind: 'none', stage: 2 }
      audio.play('hint', { rate: 1.3 })
      renderHud(); renderMsg()
      if (b.safeLeft === 0) endGame(true)
      return
    }
  } else {
    audio.play('hint', { gain: 0.6 })
  }
  renderHud(); renderMsg()
  const el = $('navi-msg'); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash')
}

// ---------- end of round ----------
function endGame(won, cell = -1) {
  const b = state.board, cfg = LEVELS[state.level], now = performance.now()
  state.phase = 'over'; state.won = won; state.hint = null; state.hover = -1; state.probe = null
  canvas.classList.remove('probing')
  const playScore = Math.round(state.score)
  const rows = [['bdPlay', null, playScore]]
  let total = playScore
  if (won) {
    const timeBonus = Math.max(0, Math.round((cfg.par - state.time) * 10))
    rows.push(['bdTime', null, timeBonus]); total += timeBonus
    if (state.shields) { rows.push(['bdShield', { n: state.shields }, state.shields * 300]); total += state.shields * 300 }
    if (!state.hintsUsed) { rows.push(['bdNoHint', null, 500]); total += 500 }
    if (cfg.mult > 1) { rows.push(['bdLevel', { n: cfg.mult }, total * (cfg.mult - 1)]); total *= cfg.mult }
  }
  let rank = '–'
  if (won) rank = !state.hits && !state.hintsUsed && state.time <= cfg.par / 2 ? 'S' : !state.hits && state.hintsUsed <= 2 ? 'A' : state.hits <= 1 && state.hintsUsed <= 6 ? 'B' : 'C'
  const prev = best[state.level]
  const newBest = won && (!prev || total > prev.score)
  state.result = { won, total, rows, rank, time: state.time, left: b.safeLeft, newBest, prevBest: prev ? prev.score : 0, top: null }

  if (won) {
    // plant a gold flag on every mine, one after another
    let k = 0
    for (let i = 0; i < b.geo.cells; i++) if (b.mines[i] && !b.revealed[i]) { b.flags[i] = 1; fx.flag[i] = now + k * 45; k++ }
    for (let i = 0; i < 14; i++) setTimeout(() => { if (state.phase === 'over' && state.won) burst(Math.floor(Math.random() * b.geo.cells), [C.gold, C.mint, C.orange, C.sky][i % 4], 14, 1.4) }, i * 110)
    audio.chime([0, 2, 4, 5, 7, 9], { gap: 0.06 }); audio.play('win', { delay: 0.35 })
    banner(t('winTitle'))
  } else {
    let k = 0
    for (let i = 0; i < b.geo.cells; i++) if (b.mines[i] && !b.revealed[i]) fx.mineShow[i] = now + 250 + (k++) * 40
    audio.play('lose', { delay: 0.5 })
  }
  audio.setScene('result')
  renderHud()
  palcade.world.analytics.logOnboardingFunnelStep(4, 'Finished a round')
  if (won) palcade.world.analytics.logOnboardingFunnelStep(5, 'Cleared a board')
  finishRound(won, total, newBest)
  setTimeout(() => { if (state.phase === 'over' && state.result) { renderResult(); $('result').hidden = false } }, won ? 1700 : 1500)
}

async function finishRound(won, total, newBest) {
  const result = state.result
  try {
    if (newBest) { best[state.level] = { time: Math.round(state.time), score: total }; await save.set('best', best); renderBest() }
    if (won) await scores.submit(total)
    const top = await scores.top(5)
    if (state.result === result) { result.top = top; renderResult() }
  } catch (err) { console.warn('score service', err) }
  await closePlay()
}

function renderResult() {
  const r = state.result, cfg = LEVELS[state.level]
  if (!r) return
  $('result').querySelector('.panel').classList.toggle('win', r.won)
  $('result-level').textContent = t('resultLevel', { level: t(cfg.name), dim: cfg.dim })
  $('result-title').textContent = t(r.won ? 'winTitle' : 'loseTitle')
  $('rank').textContent = r.rank; $('rank').classList.toggle('none', !r.won)
  $('result-time').textContent = fmtTime(r.time)
  $('result-score').textContent = r.total.toLocaleString('en-US')
  $('result-best').textContent = r.won ? (r.newBest ? t('newBest') : t('bestIs', { score: r.prevBest.toLocaleString('en-US') })) : t('loseAdvice', { left: r.left })
  const list = $('breakdown'); list.textContent = ''
  for (const [key, params, pts] of r.rows) {
    const li = document.createElement('li'), a = document.createElement('span'), v = document.createElement('b')
    a.textContent = t(key, params ?? undefined); v.textContent = `+${pts.toLocaleString('en-US')}`
    li.append(a, v); list.append(li)
  }
  const lead = $('leader-list'); lead.textContent = ''
  $('leader').hidden = !(r.top && r.top.length)
  for (const row of r.top ?? []) {
    const li = document.createElement('li'), a = document.createElement('span'), v = document.createElement('b')
    a.textContent = row.name; v.textContent = Number(row.best).toLocaleString('en-US')
    if (row.userId === palcade.player.id) li.className = 'me'
    li.append(a, v); lead.append(li)
  }
}

function toTitle() {
  state.phase = 'title'; state.result = null; state.board = null; state.paused = false
  $('game').hidden = true; $('result').hidden = true; $('pause').hidden = true; $('unpeek').hidden = true; $('title').hidden = false
  document.body.classList.remove('playing')
  audio.setScene('title')
  renderText()
}

function setPaused(value) {
  if (state.phase !== 'playing' || state.paused === value) return
  state.paused = value
  $('pause').hidden = !value
  audio.setScene(value ? 'pause' : 'play')
}

// ---------- input ----------
const press = { cell: -1, timer: 0, done: false, id: -1 }
function pointerCell(e) { const r = canvas.getBoundingClientRect(); return cellAt(e.clientX - r.left, e.clientY - r.top) }
function setHover(c) {
  if (state.hover === c) return
  state.hover = c
  renderInfo()
  if (c >= 0 && state.coach === 1 && state.board?.placed) { state.coach = 2 }
}
canvas.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch' || press.id === e.pointerId) { state.keyboard = false; setHover(pointerCell(e)) } })
canvas.addEventListener('pointerleave', () => { if (!state.keyboard) setHover(-1) })
canvas.addEventListener('pointerdown', (e) => {
  if (state.phase !== 'playing') return
  e.preventDefault()
  const c = pointerCell(e)
  state.keyboard = false; setHover(c)
  press.cell = c; press.done = false; press.id = e.pointerId
  clearTimeout(press.timer)
  if (c < 0) return
  if (e.pointerType === 'mouse') {
    if (e.button === 1) { press.done = true; middleProbe(c) }
    else if (e.button === 2) { act(c, true); press.done = true }
    else if (e.button !== 0) press.done = true
  } else {
    press.timer = setTimeout(() => { if (press.cell === c && !press.done) { press.done = true; navigator.vibrate?.(15); act(c, true) } }, 380)
  }
})
canvas.addEventListener('pointerup', (e) => {
  clearTimeout(press.timer)
  if (press.id !== e.pointerId) return
  const c = pointerCell(e)
  if (!press.done && c >= 0 && c === press.cell) act(c, false)
  press.cell = -1; press.id = -1
  if (e.pointerType === 'touch') setTimeout(() => { if (press.id === -1 && !state.keyboard) setHover(c) }, 0)
})
canvas.addEventListener('pointercancel', () => { clearTimeout(press.timer); press.cell = -1; press.id = -1 })
canvas.addEventListener('contextmenu', (e) => e.preventDefault())
// middle click anywhere on the game screen toggles pair-check mode (no autoscroll)
$('game').addEventListener('mousedown', (e) => {
  if (e.button !== 1) return
  e.preventDefault()
  if (e.target !== canvas) middleProbe(-1)
})
$('game').addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault() })

function moveCursor(dx, dy, dz, dw) {
  const geo = state.geo, n = geo.n
  let c = state.keyboard && state.hover >= 0 ? state.hover : state.hover >= 0 ? state.hover : 0
  const [x, y, z, w] = geo.coords[c]
  const cl = (v) => Math.max(0, Math.min(n - 1, v))
  c = cl(x + dx) + n * (cl(y + dy) + n * (cl(z + dz) + n * cl(w + dw)))
  state.keyboard = true; setHover(c)
}
window.addEventListener('keydown', (e) => {
  if (e.repeat && !e.key.startsWith('Arrow')) return
  const k = e.key.toLowerCase()
  if (state.tutorial >= 0) {
    if (k === 'escape') closeTutorial()
    else if (k === 'arrowright' || k === 'enter' || k === ' ') { e.preventDefault(); stepTutorial(1) }
    else if (k === 'arrowleft') stepTutorial(-1)
    return
  }
  if (k === 'm') { toggleMute(); return }
  if (state.phase === 'title') return
  if (state.phase === 'over') return
  if (k === 'escape' && state.probe && !state.paused) { toggleProbe(); return }
  if (k === 'p' || k === 'escape') { setPaused(!state.paused); audio.click(); return }
  if (state.paused) return
  const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }
  if (arrows[k]) {
    e.preventDefault()
    const [a, b] = arrows[k]
    if (e.shiftKey) moveCursor(0, 0, a, b); else moveCursor(a, b, 0, 0)
    return
  }
  if (k === ' ' || k === 'enter') { if (document.activeElement?.tagName === 'BUTTON') return; e.preventDefault(); if (state.hover >= 0) act(state.hover, state.mode === 'flag') }
  else if (k === 'f') { if (state.hover >= 0) act(state.hover, state.mode !== 'flag') }
  else if (k === 'h') useHint()
  else if (k === 'q') toggleMode()
  else if (k === 'e') toggleProbe()
  else if (k === 'r') toggleRemain()
})

function toggleMode() { state.mode = state.mode === 'open' ? 'flag' : 'open'; audio.click(); renderText() }
function toggleRemain() { prefs.remain = !prefs.remain; audio.click(); renderText(); savePrefs() }
function toggleMute() { prefs.muted = !prefs.muted; audio.setMuted(prefs.muted); if (!prefs.muted) { audio.unlock(); audio.click() } renderText(); savePrefs() }
function savePrefs() { save.set('prefs', prefs).catch((err) => console.warn('save failed', err)) }
function selectLevel(level) {
  prefs.level = level
  for (const el of document.querySelectorAll('.level')) el.setAttribute('aria-checked', String(el.dataset.level === level))
}

for (const el of document.querySelectorAll('.level')) el.addEventListener('click', () => { audio.unlock(); audio.click(); selectLevel(el.dataset.level); savePrefs() })
for (const el of document.querySelectorAll('[data-lang]')) el.addEventListener('click', () => {
  audio.unlock(); audio.click()
  text.setLocale(el.dataset.lang)
  save.set('lang', el.dataset.lang).catch((err) => console.warn('save failed', err))
})
for (const el of document.querySelectorAll('[data-mute]')) el.addEventListener('click', toggleMute)
$('start').addEventListener('click', () => { audio.unlock(); audio.chime([2, 5, 7]); startGame(prefs.level) })
$('hint-btn').addEventListener('click', useHint)
$('mode-btn').addEventListener('click', toggleMode)
for (const el of document.querySelectorAll('[data-help]')) el.addEventListener('click', () => { audio.unlock(); audio.click(); openTutorial() })
$('tut-next').addEventListener('click', () => stepTutorial(1))
$('tut-back').addEventListener('click', () => stepTutorial(-1))
$('probe-btn').addEventListener('click', toggleProbe)
$('remain-btn').addEventListener('click', toggleRemain)
$('pause-btn').addEventListener('click', () => { audio.click(); setPaused(true) })
$('resume').addEventListener('click', () => { audio.click(); setPaused(false) })
$('restart').addEventListener('click', () => { audio.click(); startGame(state.level) })
$('quit').addEventListener('click', async () => { audio.click(); await closePlay(); toTitle() })
$('again').addEventListener('click', () => { audio.chime([2, 5, 7]); startGame(state.level) })
$('result-title-btn').addEventListener('click', () => { audio.click(); toTitle() })
$('peek').addEventListener('click', () => { audio.click(); $('result').hidden = true; $('unpeek').hidden = false })
$('unpeek').addEventListener('click', () => { audio.click(); $('result').hidden = false; $('unpeek').hidden = true })
window.addEventListener('blur', () => { if (state.started) setPaused(true) })
document.addEventListener('visibilitychange', () => { if (document.hidden && state.started) setPaused(true) })
window.addEventListener('resize', layout)
new ResizeObserver(layout).observe($('board-wrap'))
new ResizeObserver(() => tess.resize()).observe($('tess'))

// ---------- title demo: how neighbours reach across boards ----------
const demo = $('demo'), dg = demo.getContext('2d')
const demoGeo = (geos[3] = makeGeometry(3))
const demoPath = [40, 0, 31, 76, 13, 80, 49, 4]
function drawDemo(now) {
  const S = demo.width, cs = 24, gap = 10, pad = (S - (9 * cs + 2 * gap)) / 2
  const idx = Math.floor(now / 1500) % demoPath.length, focus = demoPath[idx], p = Math.min(1, (now % 1500) / 300)
  const lit = new Set(demoGeo.neighbors[focus])
  dg.clearRect(0, 0, S, S)
  for (let c = 0; c < 81; c++) {
    const [x, y, z, w] = demoGeo.coords[c]
    const px = pad + z * (3 * cs + gap) + x * cs, py = pad + w * (3 * cs + gap) + y * cs
    dg.fillStyle = c === focus ? C.cream : lit.has(c) ? `rgba(255,107,53,${0.25 + 0.6 * easeOutCubic(p)})` : C.tile
    dg.fillRect(px + 1, py + 1, cs - 2, cs - 2)
  }
  dg.strokeStyle = 'rgba(240,235,216,.3)'; dg.lineWidth = 1
  for (let w = 0; w < 3; w++) for (let z = 0; z < 3; z++) dg.strokeRect(pad + z * (3 * cs + gap) - 2.5, pad + w * (3 * cs + gap) - 2.5, 3 * cs + 5, 3 * cs + 5)
}

// ---------- main loop ----------
let last = performance.now()
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now
  if (state.phase === 'title') drawDemo(now)
  else {
    if (state.phase === 'playing' && state.started && !state.paused && state.tutorial < 0) { state.time += dt; setHud('hud-time', fmtTime(state.time)) }
    draw(now)
    drawTess(now)
  }
  if (state.tutorial >= 0) drawTutorial(now)
  requestAnimationFrame(frame)
}

selectLevel(prefs.level)
renderText()
requestAnimationFrame(frame)
await palcade.ready()
palcade.world.analytics.logOnboardingFunnelStep(1, 'Loaded')

// Saved choices arrive after the title is already on screen.
try {
  const [savedBest, savedPrefs, savedLang] = await Promise.all([save.get('best'), save.get('prefs'), save.get('lang')])
  if (savedBest) best = savedBest
  if (savedPrefs) { Object.assign(prefs, savedPrefs); audio.setMuted(!!prefs.muted); if (state.phase === 'title') selectLevel(LEVELS[prefs.level] ? prefs.level : 'b') }
  if (savedLang === 'ja' || savedLang === 'en') text.setLocale(savedLang)
  renderText()
} catch (err) { console.warn('could not read save data', err) }

// Test hook for the owner's preview only (not available to players of the published game).
if (palcade.preview) window.__game = { prefs, state, middleProbe, act, useHint, getSolve, text, toggleProbe, cellRect, tess }
