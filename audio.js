// Small Web Audio mixer: generated mp3s + synthesized notes for opening cells.
const FILES = ['bgm', 'boom', 'flag', 'win', 'lose', 'shield', 'hint']
const GAIN = { boom: 0.9, flag: 0.9, win: 0.8, lose: 0.8, shield: 0.7, hint: 0.8 }
// D minor pentatonic, three octaves
const SCALE = [293.66, 349.23, 392.0, 440.0, 523.25, 587.33, 698.46, 783.99, 880.0, 1046.5, 1174.66, 1396.91, 1567.98, 1760.0]

let ctx = null, master = null, musicGain = null, musicFilter = null, sfxGain = null
const buffers = {}
let bgmNode = null, muted = false, scene = 'title', loading = null

function ensure() {
  if (ctx) return
  ctx = new (window.AudioContext || window.webkitAudioContext)()
  master = ctx.createGain(); master.gain.value = muted ? 0 : 1; master.connect(ctx.destination)
  sfxGain = ctx.createGain(); sfxGain.gain.value = 0.55; sfxGain.connect(master)
  musicGain = ctx.createGain(); musicGain.gain.value = 0; musicGain.connect(master)
  musicFilter = ctx.createBiquadFilter(); musicFilter.type = 'lowpass'; musicFilter.frequency.value = 700; musicFilter.connect(musicGain)
}

async function load() {
  await Promise.all(FILES.map(async (name) => {
    try {
      const res = await fetch(`./audio/${name}.mp3`)
      buffers[name] = await ctx.decodeAudioData(await res.arrayBuffer())
    } catch (err) { console.warn('audio load failed', name, err) }
  }))
}

function startBgm() {
  if (bgmNode || !buffers.bgm) return
  bgmNode = ctx.createBufferSource()
  bgmNode.buffer = buffers.bgm; bgmNode.loop = true
  bgmNode.connect(musicFilter); bgmNode.start()
  applyScene(1.2)
}

function applyScene(time = 0.8) {
  if (!ctx) return
  const t = ctx.currentTime
  const target = { title: [0.4, 900], play: [0.5, 16000], pause: [0.2, 500], result: [0.25, 1400] }[scene]
  musicGain.gain.cancelScheduledValues(t); musicGain.gain.setTargetAtTime(target[0], t, time / 3)
  musicFilter.frequency.cancelScheduledValues(t); musicFilter.frequency.setTargetAtTime(target[1], t, time / 3)
}

export const audio = {
  /** Call from a user gesture. */
  unlock() {
    ensure()
    if (ctx.state === 'suspended') ctx.resume()
    if (!loading) loading = load().then(startBgm)
  },
  setScene(next) { scene = next; applyScene() },
  get muted() { return muted },
  setMuted(value) {
    muted = value
    if (master) master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.03)
  },
  play(name, { delay = 0, rate = 1, gain = 1 } = {}) {
    if (!ctx || !buffers[name]) return
    const src = ctx.createBufferSource(); src.buffer = buffers[name]; src.playbackRate.value = rate
    const g = ctx.createGain(); g.gain.value = (GAIN[name] ?? 1) * gain
    src.connect(g); g.connect(sfxGain); src.start(ctx.currentTime + delay)
  },
  /** A soft plucked note on the pentatonic scale. */
  note(step, { delay = 0, gain = 0.5, type = 'triangle', length = 0.28 } = {}) {
    if (!ctx) return
    const f = SCALE[Math.max(0, Math.min(SCALE.length - 1, step))]
    const t = ctx.currentTime + delay
    const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = f
    const over = ctx.createOscillator(); over.type = 'sine'; over.frequency.value = f * 2
    const g = ctx.createGain(); const og = ctx.createGain(); og.gain.value = 0.25
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.008); g.gain.exponentialRampToValueAtTime(0.001, t + length)
    osc.connect(g); over.connect(og); og.connect(g); g.connect(sfxGain)
    osc.start(t); over.start(t); osc.stop(t + length + 0.02); over.stop(t + length + 0.02)
  },
  click() { this.note(4, { gain: 0.22, length: 0.07, type: 'square' }) },
  deny() { this.note(0, { gain: 0.25, length: 0.12, type: 'sawtooth' }) },
  chime(steps, { gap = 0.07, gain = 0.4 } = {}) { steps.forEach((s, i) => this.note(s, { delay: i * gap, gain, length: 0.5 })) },
}
