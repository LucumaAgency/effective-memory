#!/usr/bin/env node
// Transcribe un proyecto con otros motores SIN tocar su transcript.json, para
// compararlos con el de siempre antes de cambiar TRANSCRIPTOR en el .env.
//
//   npm run comparar -- <slug> [whisperx] [timestamped]
//
// Escribe en la carpeta del proyecto comparar/<motor>.json (transcripcion) y
// comparar/<motor>-huecos.json. Esa carpeta viaja con "Pedir revision", asi
// Claude puede revisar los resultados desde el servidor.
import fs from 'node:fs'
import path from 'node:path'
import { comandoTranscribir, dirProyecto } from '../server/config.js'
import { leerMeta } from '../server/proyectos.js'
import { calcularHuecos } from '../server/huecos.js'
import { correr, leerJson, escribirJson } from '../server/util.js'

const [slug, ...pedidos] = process.argv.slice(2)
if (!slug) {
  console.error('Uso: npm run comparar -- <slug> [whisperx] [timestamped]')
  process.exit(1)
}
const motores = pedidos.length ? pedidos : ['whisperx', 'timestamped']
const dir = dirProyecto(slug)
const meta = leerMeta(slug)
if (!meta || !fs.existsSync(meta.videoPath)) {
  console.error(`No encuentro el video del proyecto ${slug} (${meta?.videoPath})`)
  process.exit(1)
}
const silencios = leerJson(path.join(dir, 'silencios.json'))
const base = leerJson(path.join(dir, 'transcript.json'))
const palabras = (t) => (t?.segmentos || []).flatMap(s => s.palabras || [])
const norm = (p) => p.toLowerCase().normalize('NFD').replace(/[^a-zñ0-9]/g, '')

/** Empareja palabras iguales en orden y mide cuanto se movio el inicio. */
function desfases (a, b) {
  const pa = palabras(a), pb = palabras(b)
  const r = []
  let j = 0
  for (const w of pa) {
    const k = pb.slice(j, j + 6).findIndex(x => norm(x.p) === norm(w.p))
    if (k < 0) continue
    const x = pb[j + k]; j += k + 1
    r.push({ p: w.p, t: w.in, d: +(x.in - w.in).toFixed(3) })
  }
  return r
}

const resumen = [`Proyecto ${slug} · base: ${base?.motor || 'faster'} (${palabras(base).length} palabras, ${calcularHuecos(base, silencios).tramos.length} huecos)`]
fs.mkdirSync(path.join(dir, 'comparar'), { recursive: true })

for (const motor of motores) {
  const salida = path.join(dir, 'comparar', `${motor}.json`)
  const cmd = comandoTranscribir(meta.videoPath, salida, motor, meta.idioma)
  console.log(`\n== ${motor} (${cmd.python})`)
  const t0 = Date.now()
  try {
    await correr(cmd.python, cmd.args, { onStderr: t => { for (const l of t.split(/\r?\n/)) if (/^\[whisper\]/.test(l)) console.log(l.trim()) } })
  } catch (e) {
    resumen.push(`${motor}: FALLO · ${String(e.message).split(/\r?\n/).filter(Boolean).pop()}`)
    continue
  }
  const t = leerJson(salida)
  const h = calcularHuecos(t, silencios)
  escribirJson(path.join(dir, 'comparar', `${motor}-huecos.json`), h)
  const d = desfases(base, t)
  const movidas = d.filter(x => Math.abs(x.d) >= 0.3)
  resumen.push(`${motor}: ${((Date.now() - t0) / 1000).toFixed(0)} s · ${palabras(t).length} palabras · ` +
    `${h.tramos.length} huecos (${h.tramos.filter(x => x.tipo === 'relleno').length} muletillas) · ` +
    `${movidas.length} palabras movidas ≥0.3 s respecto a la base`)
  for (const x of movidas.slice(0, 15)) resumen.push(`   ${x.t.toFixed(2)} s "${x.p}" ${x.d > 0 ? '+' : ''}${x.d} s`)
}

console.log('\n' + resumen.join('\n'))
fs.writeFileSync(path.join(dir, 'comparar', 'resumen.txt'), resumen.join('\n') + '\n', 'utf8')
