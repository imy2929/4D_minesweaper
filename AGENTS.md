# 四次元マインスイーパー / 4D Minesweeper

Single-player logic puzzle (no server.js). Beginner 3^4 (81 cells, 8 mines), Advanced 4^4 (256 cells, 36 mines). Both levels have 2 shields.

- `logic.js` — rules, flood open, logical solver (`solve`), no-guess mine placement (`placeMines`). No DOM.
- `main.js` — screens, canvas board, input, scoring, hints, i18n dictionaries (ja/en, keep both complete).
- `tess.js` — the 4D view left of the board: cells as a cube-within-cube tesseract (W1 = outer cube), drag to rotate, hover linked to the board. Hidden on narrow/portrait screens.
- `audio.js` — Web Audio mixer (generated mp3s in `audio/` + synthesized open notes).
- `tests/logic.test.mjs` — `node tests/logic.test.mjs [mines3] [mines4]`: solver soundness + solvability stats with seeds.

The board is drawn as an n×n grid of n×n boards: x → and y ↓ inside a board, z = board column, w = board row.
Two cells are neighbours when every coordinate differs by at most 1 (up to 80 neighbours).

## Art direction
- Style line: technical blueprint illustration, fine cream linework on deep ink navy background (#0d1321), signal orange (#ff6b35) and mint (#3ddc97) accents, isometric nested cubes, clean vector feel, subtle paper grain
- Palette: #0d1321 ink, #16213a panel, #1f2e4d tile, #f0ebd8 cream, #ff6b35 signal orange, #3ddc97 mint, #6ec5ff sky, #ffd166 gold, #ef476f mine red
- Camera: flat 2D instrument panel; glyphs (mine, flag) are drawn as blueprint line icons on purpose
- Type: "Chakra Petch" for titles and numbers, "Zen Kaku Gothic New" for body (Google Fonts)
- Sound: calm kalimba/marimba loop at 96 BPM in D minor pentatonic (audio/bgm.mp3); soft wooden and glassy SFX; opening cells plays a rising pentatonic run

## Controls and helpers
- Left click opens, right click (or long press) flags; Q swaps the two. Space = left click, F = right click.
- Pair check (E or middle click, unlimited): pick two unopened cells; if exactly one is a mine, the safe one opens and the mine gets a confirmed flag (`state.proven`, passed to `solve` as known mines). When both cells are the same kind it is a failure like stepping on a mine (a shield is lost, or the round ends); the pair is remembered as `=n` tags. A middle click on a cell enters the mode with that cell as the first pick.
- With "numbers: mines left", a number that differs from the real count is drawn in a red frame.
- How to play: a 3-page dialog (`#tutorial`, `TUT` in main.js) opens on the first round (`prefs.tutorialSeen` stores `TUT_VERSION`; raise it when the explained rules change so it opens once more) and from the "How to play" buttons: shields, pair check, reading four dimensions.
