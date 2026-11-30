// 4D minesweeper rules + a logical solver (no DOM; also used by tests/logic.test.mjs).

const POP = (v) => {
  v = v - ((v >>> 1) & 0x55555555)
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

export const GLOBAL = -1 // constraint id of "all remaining mines on the board"

export function makeGeometry(n) {
  const cells = n ** 4
  const neighbors = new Array(cells)
  const coords = new Array(cells)
  for (let i = 0; i < cells; i++) {
    const x = i % n, y = Math.floor(i / n) % n, z = Math.floor(i / (n * n)) % n, w = Math.floor(i / (n * n * n))
    coords[i] = [x, y, z, w]
    const list = []
    for (let dw = -1; dw <= 1; dw++) for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy && !dz && !dw) continue
        const X = x + dx, Y = y + dy, Z = z + dz, W = w + dw
        if (X < 0 || Y < 0 || Z < 0 || W < 0 || X >= n || Y >= n || Z >= n || W >= n) continue
        list.push(X + n * (Y + n * (Z + n * W)))
      }
    neighbors[i] = list
  }
  return { n, cells, neighbors, coords, words: Math.ceil(cells / 32) }
}

export function createBoard(geo, mineCount) {
  return {
    geo,
    mineCount,
    mines: new Uint8Array(geo.cells),
    numbers: new Uint8Array(geo.cells),
    revealed: new Uint8Array(geo.cells), // 1 = opened (safe), 2 = detonated mine (shielded), shown
    flags: new Uint8Array(geo.cells),
    placed: false,
    safeLeft: geo.cells - mineCount,
  }
}

function computeNumbers(board) {
  const { geo, mines, numbers } = board
  for (let i = 0; i < geo.cells; i++) {
    let c = 0
    for (const j of geo.neighbors[i]) c += mines[j]
    numbers[i] = c
  }
}

function shuffle(arr, random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t
  }
  return arr
}

/** Opens `cell` (must be safe) and floods through zeros. Returns the opened cells in wave order: [[cell, depth], ...]. */
export function openCell(board, cell) {
  const { geo, revealed, numbers, mines, flags } = board
  const out = []
  if (revealed[cell] || mines[cell]) return out
  revealed[cell] = 1
  flags[cell] = 0
  out.push([cell, 0])
  for (let head = 0; head < out.length; head++) {
    const [c, d] = out[head]
    if (numbers[c] !== 0) continue
    for (const j of geo.neighbors[c]) {
      if (revealed[j] || mines[j]) continue
      revealed[j] = 1
      flags[j] = 0
      out.push([j, d + 1])
    }
  }
  board.safeLeft -= out.length
  return out
}

/**
 * Logical solver. Uses only what is visible: opened numbers, detonated mines and the total mine count.
 * Returns { status: Int8Array (0 unknown, 1 safe, 2 mine), reason: Array<step|undefined>, steps }.
 * step = { round, rule: 'single' | 'pair', a, b, ca, cb, scopeA, scopeB, mines, safes }
 *   a / b: the number cell of each clue (GLOBAL = whole board), ca / cb: mines still unknown in it,
 *   scopeA / scopeB: its undetermined cells at that moment, mines / safes: what the step proves.
 */
export function solve(board, { explain = true, mines: given = [] } = {}) {
  const { geo, revealed, numbers, mineCount } = board
  const { cells, neighbors, words } = geo
  const status = new Int8Array(cells)
  const reason = explain ? new Array(cells) : null
  const steps = []
  let knownMines = 0
  for (let i = 0; i < cells; i++) if (revealed[i] === 2) knownMines++
  // mines the player already knows for certain (pair check)
  for (const c of given) if (!revealed[c] && status[c] === 0) { status[c] = 2; knownMines++ }

  const clues = []
  for (let i = 0; i < cells; i++) {
    if (revealed[i] !== 1) continue
    let hidden = false
    for (const j of neighbors[i]) if (!revealed[j]) { hidden = true; break }
    if (hidden) clues.push(i)
  }

  const list = (mask) => {
    const res = []
    for (let w = 0; w < words; w++) {
      let v = mask[w]
      while (v) {
        const bit = v & -v
        res.push(w * 32 + (31 - Math.clz32(bit)))
        v ^= bit
      }
    }
    return res
  }

  for (let round = 0; round < 400; round++) {
    // Build the live constraints.
    const cons = []
    for (const i of clues) {
      const mask = new Uint32Array(words)
      let count = numbers[i], size = 0
      for (const j of neighbors[i]) {
        if (revealed[j] === 2 || status[j] === 2) count--
        else if (!revealed[j] && status[j] === 0) { mask[j >>> 5] |= 1 << (j & 31); size++ }
      }
      if (size) cons.push({ id: i, mask, count, size })
    }
    {
      const mask = new Uint32Array(words)
      let size = 0
      for (let j = 0; j < cells; j++) if (!revealed[j] && status[j] === 0) { mask[j >>> 5] |= 1 << (j & 31); size++ }
      if (size) cons.push({ id: GLOBAL, mask, count: mineCount - knownMines, size })
    }
    if (!cons.length) break

    const found = []
    const mark = (cellList, value, step) => {
      let any = false
      for (const c of cellList) {
        if (status[c] !== 0) continue
        status[c] = value
        if (value === 2) knownMines++
        if (reason) reason[c] = step
        any = true
      }
      return any
    }

    for (const c of cons) {
      if (c.count !== 0 && c.count !== c.size) continue
      const scope = list(c.mask)
      const step = { round, rule: 'single', a: c.id, b: null, ca: c.count, cb: 0, scopeA: scope, scopeB: [], mines: [], safes: [] }
      if (c.count === 0) step.safes = scope; else step.mines = scope
      if (mark(scope, c.count === 0 ? 1 : 2, step)) found.push(step)
    }

    if (!found.length) {
      const onlyA = new Uint32Array(words), onlyB = new Uint32Array(words)
      for (let i = 0; i < cons.length; i++) {
        const A = cons[i]
        for (let j = 0; j < cons.length; j++) {
          if (i === j) continue
          const B = cons[j]
          const diff = A.count - B.count
          if (diff < 0) continue
          let na = 0, nb = 0, overlap = 0
          for (let w = 0; w < words; w++) {
            const a = A.mask[w], b = B.mask[w]
            onlyA[w] = a & ~b; onlyB[w] = b & ~a
            na += POP(onlyA[w]); nb += POP(onlyB[w]); overlap |= a & b
          }
          if (!overlap || diff !== na || na + nb === 0) continue
          const step = {
            round, rule: 'pair', a: A.id, b: B.id, ca: A.count, cb: B.count,
            scopeA: explain ? list(A.mask) : [], scopeB: explain ? list(B.mask) : [],
            mines: list(onlyA), safes: list(onlyB),
          }
          const m1 = mark(step.mines, 2, step), m2 = mark(step.safes, 1, step)
          if (m1 || m2) found.push(step)
        }
      }
    }
    if (!found.length) break
    for (const s of found) steps.push(s)
  }
  return { status, reason, steps }
}

/** Plays the board with the solver alone from the current position. Returns the number of safe cells left unopened (0 = solvable by logic). */
export function logicRemainder(board) {
  for (let guard = 0; guard < 1000 && board.safeLeft > 0; guard++) {
    const { status } = solve(board, { explain: false })
    let opened = 0
    for (let i = 0; i < board.geo.cells; i++) {
      if (status[i] === 1 && !board.revealed[i]) opened += openCell(board, i).length
    }
    if (!opened) break
  }
  return board.safeLeft
}

/**
 * Places the mines after the first click so that `first` is safe (and, when the board is big enough, a zero),
 * retrying until the whole board can be solved by logic alone. Returns { solvable, attempts }.
 */
export function placeMines(board, first, random, { maxAttempts = 200, budgetMs = 350, now = () => Date.now() } = {}) {
  const { geo, mineCount } = board
  const zone = new Uint8Array(geo.cells)
  zone[first] = 1
  // Keep the neighbourhood of the first click clear while enough room is left for the mines.
  const room = Math.max(mineCount * 3, Math.floor(geo.cells * 0.4))
  let free = geo.cells - 1
  for (const j of shuffle(geo.neighbors[first].slice(), random)) {
    if (free - 1 < room) break
    zone[j] = 1
    free--
  }
  const pool = []
  for (let i = 0; i < geo.cells; i++) if (!zone[i]) pool.push(i)

  const start = now()
  let best = null, bestLeft = Infinity, attempts = 0
  while (attempts < maxAttempts) {
    attempts++
    const mines = new Uint8Array(geo.cells)
    shuffle(pool, random)
    for (let k = 0; k < mineCount; k++) mines[pool[k]] = 1
    const trial = createBoard(geo, mineCount)
    trial.mines = mines
    computeNumbers(trial)
    openCell(trial, first)
    const left = logicRemainder(trial)
    if (left < bestLeft) { bestLeft = left; best = mines }
    if (left === 0 || now() - start > budgetMs) break
  }
  board.mines = best
  computeNumbers(board)
  board.placed = true
  return { solvable: bestLeft === 0, attempts }
}

export const neighborStats = (board, cell) => {
  let hidden = 0, flagged = 0, boom = 0
  for (const j of board.geo.neighbors[cell]) {
    if (board.revealed[j] === 2) boom++
    else if (!board.revealed[j]) { hidden++; if (board.flags[j]) flagged++ }
  }
  return { hidden, flagged, boom, remaining: board.numbers[cell] - flagged - boom }
}

export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
