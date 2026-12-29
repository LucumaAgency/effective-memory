#!/usr/bin/env node
// Mide un audio para decidir donde colocarlo: tempo, golpes fuertes y volumen por segundo.
//   npm run golpes -- <archivo de audio> [--json]
import { spawnSync } from 'node:child_process'
import { cfg } from '../server/config.js'

const archivo = process.argv[2]
if (!archivo) { console.error('Uso: npm run golpes -- <archivo de audio> [--json]'); process.exit(1) }
const HZ = 11025, PASO = 110          // unos 10 ms por paso
const r = spawnSync(cfg.ffmpeg, ['-v', 'error', '-i', archivo, '-map', '0:a:0', '-ac', '1', '-ar', String(HZ), '-f', 'f32le', '-'],
  { maxBuffer: 1024 * 1048576, windowsHide: true })
if (r.status !== 0) { console.error(String(r.stderr || r.error)); process.exit(1) }
const x = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)))
const n = Math.floor(x.length / PASO)
const seg = PASO / HZ

const db = new Float32Array(n)
for (let i = 0; i < n; i++) {
  let s = 0
  for (let j = i * PASO; j < (i + 1) * PASO; j++) s += x[j] * x[j]
  db[i] = 10 * Math.log10(s / PASO + 1e-7)
}
// Golpe = subida brusca de energia respecto a los 50 ms anteriores.
const subida = Float32Array.from(db, (v, i) => {
  let antes = -70
  for (let k = Math.max(0, i - 5); k < i; k++) antes = Math.max(antes, db[k])
  return Math.max(0, v - antes)
})
const golpes = []
for (let i = 1; i < n - 1; i++) {
  if (subida[i] < 3 || db[i] < -45) continue
  let maximo = true
  for (let k = Math.max(0, i - 8); k <= Math.min(n - 1, i + 8); k++) if (subida[k] > subida[i]) maximo = false
  if (maximo && (!golpes.length || i * seg - golpes.at(-1).t > 0.08)) golpes.push({ t: +(i * seg).toFixed(2), fuerza: +subida[i].toFixed(1) })
}
// Tempo por autocorrelacion de las subidas, entre 70 y 180 pulsos por minuto.
let bpm = null, mejor = 0
for (let p = 70; p <= 180; p += 0.5) {
  const d = 60 / p / seg
  let s = 0
  for (let i = 0; i + d + 1 < n; i++) {
    const j = Math.floor(i + d), f = i + d - j
    s += subida[i] * (subida[j] * (1 - f) + subida[j + 1] * f)
  }
  s /= n - d
  if (s > mejor) { mejor = s; bpm = p }
}
const porSegundo = []
for (let t = 0; t < n * seg; t++) {
  const tramo = db.slice(Math.floor(t / seg), Math.floor((t + 1) / seg))
  if (tramo.length) porSegundo.push(Math.round(tramo.reduce((a, b) => a + b, 0) / tramo.length))
}
const datos = { duracion: +(x.length / HZ).toFixed(2), bpm: golpes.length > 3 ? bpm : null, golpes, volumenPorSegundo: porSegundo }
if (process.argv.includes('--json')) console.log(JSON.stringify(datos))
else {
  console.log(`duración ${datos.duracion} s · tempo aproximado ${datos.bpm ?? '—'} (puede ser el doble o la mitad)`)
  console.log('golpes más fuertes:', [...golpes].sort((a, b) => b.fuerza - a.fuerza).slice(0, 20).sort((a, b) => a.t - b.t).map(g => g.t).join(', ') || 'ninguno')
  console.log('volumen por segundo (dB):', porSegundo.join(' '))
}
