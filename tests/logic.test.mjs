// node tests/logic.test.mjs [mines3] [mines4]  — reproducible checks of the rules and the solver.
import assert from 'node:assert'
import { makeGeometry, createBoard, placeMines, openCell, solve, logicRemainder, mulberry32 } from '../logic.js'

const config = { 3: Number(process.argv[2] || 6), 4: Number(process.argv[3] || 20) }
for (const n of [3, 4]) {
  const geo = makeGeometry(n)
  assert.equal(geo.neighbors[0].length, 15)
  let solvable = 0, total = 0, ms = 0, maxMs = 0, opening = 0, stepsSum = 0
  for (let seed = 1; seed <= 40; seed++) {
    const random = mulberry32(seed * 7919 + n)
    const board = createBoard(geo, config[n])
    const first = Math.floor(random() * geo.cells)
    const t = performance.now()
    const res = placeMines(board, first, random, { budgetMs: 1e9 })
    const dt = performance.now() - t
    ms += dt; maxMs = Math.max(maxMs, dt)
    assert.equal(board.mines.reduce((a, b) => a + b, 0), config[n])
    assert.equal(board.mines[first], 0)
    const opened = openCell(board, first)
    opening += opened.length
    // The solver must never call a mine safe or a safe cell a mine.
    let rounds = 0
    while (board.safeLeft > 0) {
      const { status, steps } = solve(board)
      let n2 = 0
      for (let i = 0; i < geo.cells; i++) {
        if (status[i] === 1) { assert.equal(board.mines[i], 0, 'safe is a mine'); n2 += openCell(board, i).length }
        if (status[i] === 2) assert.equal(board.mines[i], 1, 'mine is safe')
      }
      rounds++
      if (!n2) break
    }
    stepsSum += rounds
    total++
    if (res.solvable) { solvable++; assert.equal(board.safeLeft, 0) }
  }
  console.log(`${n}^4 mines=${config[n]}: solvable ${solvable}/${total}, avg gen ${(ms / total).toFixed(0)}ms max ${maxMs.toFixed(0)}ms, avg first opening ${(opening / total).toFixed(1)} cells, avg solver passes ${(stepsSum / total).toFixed(1)}`)
}
console.log('ok')
