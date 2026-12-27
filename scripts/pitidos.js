// Pitido de TV sobre las palabrotas, dejando oir el inicio ("f-beep").
//   npm run pitidos -- <proyecto>             escribe proyectos/<slug>/pitidos.json (la lista a revisar)
//   npm run pitidos -- <proyecto> --render    aplica la lista -> renders/<slug>/pitidos/<slug>.mp4
//   npm run pitidos -- <proyecto> --rehacer   vuelve a buscar en la transcripcion (pisa la lista)
// El original no se toca y la imagen se copia sin recomprimir: solo cambia el audio.
import fs from 'node:fs'
import path from 'node:path'
import { cfg, dirProyecto } from '../server/config.js'
import { leerJson, escribirJson, correr } from '../server/util.js'
import { leerMeta } from '../server/proyectos.js'
import { dirRenders } from '../server/render.js'

const PALABROTAS = /^((mother|mutha)?fuck\w*|(bull|horse|dip)?shit\w*|bitch\w*|(ass|arse)holes?|(god)?damn\w*|damm?it|damm|hell|crap\w*|[a-z]+\*+[a-z]*)$/i
const limpiar = p => p.toLowerCase().replace(/[’']s$/, '').replace(/[^a-z*]/g, '')

const args = process.argv.slice(2)
const slug = args.find(a => !a.startsWith('--'))
const salir = m => { console.error(m); process.exit(1) }
if (!slug) salir('Uso: npm run pitidos -- <proyecto> [--render] [--rehacer]')
const meta = leerMeta(slug)
if (!meta) salir(`No existe el proyecto ${slug}`)
const archivo = path.join(dirProyecto(slug), 'pitidos.json')

function buscar () {
  const t = leerJson(path.join(dirProyecto(slug), 'transcript.json'))
  if (!t) salir('El proyecto no tiene transcript.json: falta procesarlo')
  const silencios = leerJson(path.join(dirProyecto(slug), 'silencios.json'), { tramos: [] }).tramos
  const items = []
  for (const w of t.segmentos.flatMap(s => s.palabras || [])) {
    if (!PALABROTAS.test(limpiar(w.p))) continue
    const dur = w.out - w.in
    const mudo = silencios.reduce((s, x) => s + Math.max(0, Math.min(w.out, x.out) - Math.max(w.in, x.in)), 0)
    const enSilencio = mudo > dur / 2   // ahi no suena nada: Whisper la ubico mal o la invento
    items.push({
      palabra: w.p,
      in: +(w.in + Math.min(0.12, dur * 0.3)).toFixed(3),   // deja oir la "f"
      out: +(w.out + 0.05).toFixed(3),
      activo: !enSilencio,
      ...(enSilencio ? { revisar: 'cae en silencio' } : dur < 0.12 ? { revisar: 'tiempo dudoso' } : {})
    })
  }
  return { idioma: t.idioma, frecuencia: 1000, volumen: 0.25, items }
}

let plan = leerJson(archivo)
if (!plan || args.includes('--rehacer')) {
  plan = buscar()
  escribirJson(archivo, plan)
}
const reloj = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`
for (const x of plan.items) {
  console.log(`${x.activo === false ? '  no ' : '  si '} ${reloj(x.in)} - ${reloj(x.out)}  ${x.palabra || ''}${x.revisar ? `  (revisar: ${x.revisar})` : ''}`)
}
const activos = plan.items.filter(x => x.activo !== false && x.out > x.in).sort((a, b) => a.in - b.in)
console.log(`${activos.length} pitidos activos · ${archivo}`)

if (args.includes('--render')) {
  if (!activos.length) salir('No hay ningun pitido activo')
  if (!fs.existsSync(meta.videoPath)) salir(`No existe el video: ${meta.videoPath}`)
  const tramos = []
  for (const x of activos) {
    const u = tramos.at(-1)
    if (u && x.in <= u.out) u.out = Math.max(u.out, x.out)
    else tramos.push({ in: x.in, out: x.out })
  }
  const cuando = tramos.map(x => `between(t,${x.in},${x.out})`).join('+')
  // Bloques de 256 muestras: con los de fabrica el pitido entra hasta 20 ms tarde.
  const filtro = [
    `[0:a]aresample=48000,aformat=channel_layouts=stereo,asetnsamples=256,volume=0:enable='${cuando}'[voz]`,
    `sine=frequency=${plan.frecuencia || 1000}:sample_rate=48000,aformat=channel_layouts=stereo,volume=${(plan.volumen ?? 0.25) * 8},asetnsamples=256,volume=0:enable='not(${cuando})'[bip]`,
    '[voz][bip]amix=inputs=2:duration=first:normalize=0[a]'
  ].join(';')   // sine sale a 1/8 de amplitud, de ahi el x8
  const dir = path.join(dirRenders(slug), 'pitidos')
  fs.mkdirSync(dir, { recursive: true })
  const salida = path.join(dir, `${slug}.mp4`)
  await correr(cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', meta.videoPath,
    '-filter_complex', filtro, '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', salida])
    .catch(e => salir(e.message))
  console.log(`Listo: ${salida}`)
}
