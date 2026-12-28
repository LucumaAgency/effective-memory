// Pitidos de TV sobre las palabrotas (en ingles): lista revisable + render de audio.
// La lista vive en proyectos/<slug>/pitidos.json y viaja por git; el render, en
// renders/<slug>/pitidos/. El original no se toca y la imagen se copia sin
// recomprimir, asi que rehacerlo tras un ajuste cuesta segundos.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { cfg, dirProyecto } from './config.js'
import { leerJson, escribirJson, correr } from './util.js'
import { leerMeta } from './proyectos.js'
import { dirRenders } from './render.js'

const PALABROTAS = /^((mother|mutha)?fuck\w*|(bull|horse|dip)?shit\w*|bitch\w*|(ass|arse)holes?|(god)?damn\w*|damm?it|damm|hell|crap\w*|[a-z]+\*+[a-z]*)$/
// Whisper suaviza palabrotas. Estas salen como "revisar", sin pitido hasta confirmarlas.
const SUAVIZADAS = /^(ship|sheet|duck(ed|ing)?|fork(ed|ing)?|fudge\w*|frick\w*|freak\w*|heck|dam)$/
const FRASES = [
  /\bcatch (that|this|it)$/, /\bshut$/, /\bwhat the \w+$/, /\bholy \w+$/,
  /\bpiece of \w+$/, /\bfull of \w+$/, /\bgive a \w+$/
]
const MARGEN_ANTES = 0.05
const MARGEN_DESPUES = 0.1
const ALARGUE_MAX = 0.35   // voz sin transcribir pegada a la palabra ("daaamn")

const limpiar = p => String(p).toLowerCase().replace(/[’']s$/, '').replace(/[^a-z*]/g, '')
const r3 = n => +n.toFixed(3)

const archivoPlan = slug => path.join(dirProyecto(slug), 'pitidos.json')
export const dirPitidos = slug => path.join(dirRenders(slug), 'pitidos')
const archivoSello = slug => path.join(dirPitidos(slug), 'render.json')
export const leerPitidos = slug => leerJson(archivoPlan(slug), null)
export const esIngles = idioma => /^en/i.test(idioma || '')

export function buscarPitidos (transcript, silencios = []) {
  const items = []
  const palabras = (transcript.segmentos || []).flatMap(s => s.palabras || [])
  const rellenos = transcript.rellenos || []
  palabras.forEach((w, i) => {
    const p = limpiar(w.p)
    const segura = PALABROTAS.test(p)
    const frase = palabras.slice(Math.max(0, i - 2), i + 1).map(x => limpiar(x.p)).join(' ')
    if (!segura && !SUAVIZADAS.test(p) && !FRASES.some(f => f.test(frase))) return

    const mudo = silencios.reduce((s, x) => s + Math.max(0, Math.min(w.out, x.out) - Math.max(w.in, x.in)), 0)
    const enSilencio = mudo > (w.out - w.in) / 2   // ahi no suena nada: mal ubicada o inventada
    const pegado = rellenos.find(x => Math.abs(x.in - w.out) < 0.03)
    const fin = pegado ? Math.min(pegado.out, w.out + ALARGUE_MAX) : w.out
    const revisar = !segura
      ? 'puede ser una palabrota mal oída'
      : enSilencio ? 'cae en silencio' : w.out - w.in < 0.12 ? 'tiempo dudoso' : null
    items.push({
      palabra: w.p,
      in: r3(Math.max(0, w.in - MARGEN_ANTES)),
      out: r3(fin + MARGEN_DESPUES),
      activo: segura && !enSilencio,
      ...(revisar ? { revisar } : {})
    })
  })
  return { idioma: transcript.idioma, frecuencia: 1000, volumen: 0.1, items }
}

/** Crea la lista desde la transcripcion. Pisa la que hubiera. */
export function rehacerPitidos (slug) {
  const t = leerJson(path.join(dirProyecto(slug), 'transcript.json'))
  if (!t) throw new Error('El proyecto no tiene transcript.json: falta procesarlo')
  const silencios = leerJson(path.join(dirProyecto(slug), 'silencios.json'), { tramos: [] }).tramos
  const plan = buscarPitidos(t, silencios)
  escribirJson(archivoPlan(slug), plan)
  return plan
}

/** Guarda la lista editada en el panel. */
export function guardarPitidos (slug, { items, volumen } = {}) {
  const meta = leerMeta(slug)
  if (!meta) throw new Error(`No existe el proyecto ${slug}`)
  if (!Array.isArray(items)) throw new Error('Falta la lista de pitidos')
  const tope = meta.duracion || Infinity
  const limpios = items.map(x => {
    const ini = Math.max(0, Number(x.in))
    const fin = Math.min(tope, Number(x.out))
    if (x.in == null || x.out == null || !Number.isFinite(ini) || !(fin > ini)) {
      throw new Error(`Tiempos no válidos en "${x.palabra || 'pitido'}": el final debe ir después del inicio`)
    }
    return {
      palabra: String(x.palabra || '').slice(0, 60),
      in: r3(ini),
      out: r3(fin),
      activo: x.activo !== false,
      ...(x.revisar ? { revisar: String(x.revisar).slice(0, 200) } : {})
    }
  }).sort((a, b) => a.in - b.in)
  const previo = leerPitidos(slug) || { idioma: null, frecuencia: 1000, volumen: 0.1 }
  const vol = volumen == null || volumen === '' ? NaN : Number(volumen)
  const plan = { ...previo, volumen: Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : previo.volumen, items: limpios }
  escribirJson(archivoPlan(slug), plan)
  return plan
}

export function tramosActivos (plan) {
  const tramos = []
  const activos = (plan?.items || []).filter(x => x.activo !== false && x.out > x.in).sort((a, b) => a.in - b.in)
  for (const x of activos) {
    const u = tramos.at(-1)
    if (u && x.in <= u.out) u.out = Math.max(u.out, x.out)
    else tramos.push({ in: x.in, out: x.out })
  }
  return tramos
}

// Solo lo que cambia el resultado: retocar una nota no obliga a renderizar.
const huella = (plan, meta) => createHash('sha1').update(JSON.stringify([
  tramosActivos(plan), plan.frecuencia || 1000, plan.volumen ?? 0.1, meta.bytes, meta.duracion
])).digest('hex').slice(0, 12)

function renderHecho (slug) {
  const sello = leerJson(archivoSello(slug), null)
  return sello && fs.existsSync(path.join(dirPitidos(slug), sello.archivo)) ? sello : null
}

const trabajos = new Map()

export function estadoPitidos (slug) {
  const plan = leerPitidos(slug)
  const meta = leerMeta(slug)
  const hecho = renderHecho(slug)
  const activos = tramosActivos(plan).length
  return {
    fase: 'inactivo',
    ...trabajos.get(slug),
    hecho,
    activos,
    pendiente: !!(plan && meta && activos && hecho?.huella !== huella(plan, meta))
  }
}

async function render (slug, plan, meta) {
  const cuando = tramosActivos(plan).map(x => `between(t,${x.in},${x.out})`).join('+')
  // Bloques de 256 muestras: con los de fabrica el pitido entra hasta 20 ms tarde.
  const filtro = [
    `[0:a]aresample=48000,aformat=channel_layouts=stereo,asetnsamples=256,volume=0:enable='${cuando}'[voz]`,
    `sine=frequency=${plan.frecuencia || 1000}:sample_rate=48000,aformat=channel_layouts=stereo,volume=${(plan.volumen ?? 0.1) * 8},asetnsamples=256,volume=0:enable='not(${cuando})'[bip]`,
    '[voz][bip]amix=inputs=2:duration=first:normalize=0[a]'
  ].join(';')   // sine sale a 1/8 de amplitud, de ahi el x8
  const dir = dirPitidos(slug)
  fs.mkdirSync(dir, { recursive: true })
  // Se escribe aparte y se renombra: un fallo a medias no estropea el anterior.
  const temporal = path.join(dir, 'en-curso.mp4')
  await correr(cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', meta.videoPath,
    '-filter_complex', filtro, '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', temporal])

  const marca = huella(plan, meta)
  let archivo = `${slug}.mp4`
  for (let intento = 0; ; intento++) {
    try { fs.renameSync(temporal, path.join(dir, archivo)); break } catch (e) {
      // Windows no deja reemplazar un archivo abierto en un reproductor.
      if (intento >= 5) throw e
      if (intento === 4) archivo = `${slug}-${marca.slice(0, 6)}.mp4`
      else await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  escribirJson(archivoSello(slug), { archivo, huella: marca, creado: new Date().toISOString() })
  return path.join(dir, archivo)
}

/** Renderiza la lista guardada. Si cambia mientras tanto, vuelve a renderizar. */
export async function renderizarPitidos (slug) {
  for (;;) {
    const plan = leerPitidos(slug)
    const meta = leerMeta(slug)
    if (!meta) throw new Error(`No existe el proyecto ${slug}`)
    if (!tramosActivos(plan).length) throw new Error('No hay ningún pitido activo')
    if (!meta.videoPath || !fs.existsSync(meta.videoPath)) throw new Error(`No existe el video: ${meta.videoPath}`)
    if (meta.tieneAudio === false) throw new Error('El video no tiene audio')
    const salida = await render(slug, plan, meta)
    if (!estadoPitidos(slug).pendiente) return salida
  }
}

export function lanzarPitidos (slug) {
  if (trabajos.get(slug)?.fase === 'renderizando') return estadoPitidos(slug)   // el bucle recoge el cambio
  if (!tramosActivos(leerPitidos(slug)).length) {
    trabajos.delete(slug)
    return estadoPitidos(slug)
  }
  trabajos.set(slug, { fase: 'renderizando' })
  renderizarPitidos(slug)
    .then(() => trabajos.set(slug, { fase: 'listo' }))
    .catch(e => {
      console.error(`[pitidos ${slug}]`, e.message)
      trabajos.set(slug, { fase: 'error', error: e.message.split(/\r?\n/).filter(Boolean).slice(-2).join(' ') })
    })
  return estadoPitidos(slug)
}

/** Al terminar el ingest: lista y render solos, solo en ingles. Una lista existente se respeta. */
export function pitidosTrasIngest (slug) {
  try {
    const t = leerJson(path.join(dirProyecto(slug), 'transcript.json'))
    if (!esIngles(t?.idioma)) return
    if (!leerPitidos(slug)) rehacerPitidos(slug)
    if (estadoPitidos(slug).pendiente) lanzarPitidos(slug)
  } catch (e) { console.error(`[pitidos ${slug}]`, e.message) }   // no debe tumbar el ingest
}

/** Tras "Traer entrega": renderiza las listas que llegaron cambiadas. */
export function pitidosTrasTraer (archivos) {
  const slugs = new Set(archivos.map(f => /^proyectos\/([^/]+)\/pitidos\.json$/.exec(f)?.[1]).filter(Boolean))
  return [...slugs].filter(slug => {
    const video = leerMeta(slug)?.videoPath
    if (!video || !fs.existsSync(video) || !estadoPitidos(slug).pendiente) return false
    lanzarPitidos(slug)
    return true
  })
}
