// Musica y efectos sobre una pieza terminada (el original, un clip o una version cortada).
// La lista vive en proyectos/<slug>/audio.json y los sonidos en proyectos/<slug>/audio/:
// viajan por git. El render sale en renders/<slug>/audio/ y la imagen se copia tal cual.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { cfg, dirProyecto } from './config.js'
import { leerJson, escribirJson, correr, slugify, publicarVideo } from './util.js'
import { leerMeta } from './proyectos.js'
import { dirRenders } from './render.js'
import { dirClips, leerPlan, lineaDelClip, transcriptDelClip } from './clips.js'
import { dirCortes, leerPlanCortes, construirMapa, traducir } from './cortes.js'
import { dirPitidos, estadoPitidos } from './pitidos.js'
import { ganancia, ATENUACION } from '../web/js/mezcla.js'

const TIPOS = /\.(mp3|m4a|aac|ogg|opus|wav|flac|aif|aiff|wma)$/i
const DIRECTOS = /\.(mp3|m4a)$/i     // el resto se convierte: un WAV pesa demasiado para git
const TOPE_BYTES = 60 * 1048576
const HZ_VOLUMEN = 1000
const r3 = n => +Number(n).toFixed(3)

const archivoPlan = slug => path.join(dirProyecto(slug), 'audio.json')
export const dirSonidos = slug => path.join(dirProyecto(slug), 'audio')
export const dirMezclas = slug => path.join(dirRenders(slug), 'audio')

function exigirProyecto (slug) {
  const meta = leerMeta(slug)
  if (!meta) throw new Error(`No existe el proyecto ${slug}`)
  return meta
}

/** "original" | "clip:v1__c01" | "cortes:v1" */
function resolverBase (slug, base) {
  const meta = exigirProyecto(slug)
  if (base === 'original') {
    const p = estadoPitidos(slug)
    const conPitidos = p.hecho && !p.pendiente && p.activos
    return {
      video: conPitidos ? path.join(dirPitidos(slug), p.hecho.archivo) : meta.videoPath,
      salida: slug,
      conPitidos: !!conPitidos
    }
  }
  const m = /^(clip|cortes):([\w.-]+)$/.exec(base || '')
  if (!m || m[2].includes('..')) throw new Error(`Base de audio no válida: ${base}`)
  return m[1] === 'clip'
    ? { video: path.join(dirClips(slug), `${m[2]}.mp4`), salida: m[2] }
    : { video: path.join(dirCortes(slug), `${m[2]}.mp4`), salida: `cortes-${m[2]}` }
}

const sondeos = new Map()
async function sondear (archivo) {
  if (!archivo || !fs.existsSync(archivo)) throw new Error(`No existe el archivo: ${archivo}. Si es un clip, renderízalo primero.`)
  const st = fs.statSync(archivo)
  const sello = `${archivo}|${st.size}|${st.mtimeMs}`
  if (!sondeos.has(sello)) {
    const { out } = await correr(cfg.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', archivo])
    const d = JSON.parse(out)
    sondeos.set(sello, {
      sello,
      duracion: Number(d.format?.duration || 0),
      tieneAudio: d.streams.some(s => s.codec_type === 'audio')
    })
  }
  return sondeos.get(sello)
}

/** Tramos con voz y momentos a los que conviene imantar, en segundos de la pieza. */
function referencias (slug, base, duracion) {
  const transcript = leerJson(path.join(dirProyecto(slug), 'transcript.json'), { segmentos: [] })
  let palabras = (transcript.segmentos || []).flatMap(s => s.palabras?.length ? s.palabras : [{ in: s.in, out: s.out }])
  const imanes = [0, duracion]
  const [tipo, clave] = base.split(':')
  if (tipo === 'clip') {
    const [entrega, id] = clave.split('__')
    const clip = (leerPlan(slug, entrega)?.clips || []).find(c => c.id === id)
    if (!clip) palabras = []
    else {
      const linea = lineaDelClip(clip)
      palabras = transcriptDelClip(transcript, linea, clip.ajustes || []).segmentos[0].palabras
      const graficos = leerJson(path.join(dirProyecto(slug), 'entregas', entrega, 'graficos.json'), null)?.graficos || []
      for (const g of graficos.filter(g => g.clip === id)) imanes.push(linea.aClip(g.in), linea.aClip(g.out))
      for (const x of linea.tramos || []) imanes.push(linea.aClip(x.in))
    }
  } else if (tipo === 'cortes') {
    const mapa = construirMapa(leerPlanCortes(slug, clave)?.conservar || [])
    palabras = palabras.map(w => ({ in: traducir(mapa, w.in), out: traducir(mapa, w.out) }))
      .filter(w => w.in !== null && w.out !== null)
    for (const s of mapa) imanes.push(s.in + s.desplazamiento)
  }
  const voz = []
  for (const w of palabras.filter(w => w.out > 0 && w.in < duracion && w.out > w.in).sort((a, b) => a.in - b.in)) {
    const u = voz.at(-1)
    if (u && w.in - u.out < 0.8) u.out = Math.max(u.out, r3(w.out))
    else voz.push({ in: r3(Math.max(0, w.in)), out: r3(w.out) })
  }
  return { voz, imanes: [...new Set(imanes.filter(t => t !== null && t >= 0 && t <= duracion).map(r3))] }
}

const VACIA = { volumenVideo: 1, items: [] }
const leerMezcla = (slug, base) => leerJson(archivoPlan(slug), null)?.mezclas?.[base] || VACIA
const resumen = x => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12)

function rutaSonido (slug, archivo) {
  const nombre = path.basename(String(archivo || '').replace(/\\/g, '/'))
  if (!TIPOS.test(nombre)) throw new Error(`"${nombre}" no es un audio reconocido`)
  return path.join(dirSonidos(slug), nombre)
}

export async function listarSonidos (slug) {
  const dir = dirSonidos(slug)
  if (!fs.existsSync(dir)) return []
  const lista = []
  for (const archivo of fs.readdirSync(dir).filter(f => TIPOS.test(f)).sort()) {
    try { lista.push({ archivo, duracion: r3((await sondear(path.join(dir, archivo))).duracion) }) } catch (e) {
      lista.push({ archivo, duracion: 0, error: 'no se puede leer' })
    }
  }
  return lista
}

function huellaRender (slug, base, mezcla, info, voz) {
  return resumen([mezcla.volumenVideo, mezcla.items.map(({ id, ...x }) => {
    const f = rutaSonido(slug, x.archivo)
    return [x, fs.existsSync(f) ? fs.statSync(f).size : 0]
  }), info.sello, mezcla.items.some(x => x.bajarConVoz) ? voz : 0])
}

const trabajos = new Map()
const selloDe = (slug, salida) => path.join(dirMezclas(slug), `${salida}.json`)

export async function estadoAudio (slug, base) {
  const b = resolverBase(slug, base)
  const info = await sondear(b.video)
  const mezcla = leerMezcla(slug, base)
  const { voz, imanes } = referencias(slug, base, info.duracion)
  const sello = leerJson(selloDe(slug, b.salida), null)
  const hecho = sello && fs.existsSync(path.join(dirMezclas(slug), sello.archivo)) ? sello : null
  return {
    base,
    duracion: info.duracion,
    tieneAudio: info.tieneAudio,
    conPitidos: !!b.conPitidos,
    mezcla,
    version: resumen(mezcla),
    sonidos: await listarSonidos(slug),
    voz,
    imanes,
    fase: 'inactivo',
    ...trabajos.get(`${slug}|${base}`),
    hecho,
    pendiente: mezcla.items.length > 0 && hecho?.huella !== huellaRender(slug, base, mezcla, info, voz)
  }
}

export function listarMezclas (slug) {
  const dir = dirMezclas(slug)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => leerJson(path.join(dir, f), null))
    .filter(x => x?.archivo && fs.existsSync(path.join(dir, x.archivo)))
}

const entre = (v, min, max, def) => {
  const n = v == null || v === '' ? NaN : Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
}

/** Guarda la mezcla de una base. "version" evita pisar lo que llego con "Traer entrega". */
export async function guardarAudio (slug, base, { mezcla, version }) {
  const b = resolverBase(slug, base)
  const { duracion } = await sondear(b.video)
  if (!Array.isArray(mezcla?.items)) throw new Error('Falta la lista de audios')
  const sonidos = new Map((await listarSonidos(slug)).map(s => [s.archivo, s.duracion]))
  const ids = new Set()
  const items = mezcla.items.map((x, i) => {
    const archivo = path.basename(rutaSonido(slug, x.archivo))
    if (!sonidos.has(archivo)) throw new Error(`Falta el archivo de audio: ${archivo}`)
    const largo = sonidos.get(archivo)
    const ini = entre(x.in, 0, duracion - 0.1, 0)
    const desde = entre(x.desde, 0, Math.max(0, largo - 0.1), 0)
    const tope = x.repetir ? duracion : Math.min(duracion, ini + largo - desde)
    const fin = entre(x.out, 0, tope, tope)
    if (fin - ini < 0.05) throw new Error(`"${archivo}" queda sin duración`)
    let id = /^[\w-]{1,30}$/.test(x.id || '') ? x.id : `a${i + 1}`
    while (ids.has(id)) id += '_'
    ids.add(id)
    return {
      id,
      archivo,
      pista: x.pista === 'efectos' ? 'efectos' : 'musica',
      in: r3(ini),
      out: r3(fin),
      desde: r3(desde),
      volumen: r3(entre(x.volumen, 0, 1, 0.5)),
      entrada: r3(entre(x.entrada, 0, fin - ini, 0)),
      salida: r3(entre(x.salida, 0, fin - ini, 0)),
      bajarConVoz: !!x.bajarConVoz,
      ...(x.bajarConVoz ? { atenuacion: r3(entre(x.atenuacion, 0, 1, ATENUACION)) } : {}),
      repetir: !!x.repetir,
      ...(x.nota ? { nota: String(x.nota).slice(0, 200) } : {})
    }
  }).sort((p, q) => p.in - q.in)
  // Sin ningun await entre leer y escribir: dos guardados no se pisan.
  if (version && version !== resumen(leerMezcla(slug, base))) {
    throw new Error('El audio de este video cambió por otro lado (¿trajiste una entrega?). Recarga la página.')
  }
  const plan = leerJson(archivoPlan(slug), null) || { mezclas: {} }
  plan.mezclas ||= {}
  plan.mezclas[base] = { volumenVideo: r3(entre(mezcla.volumenVideo, 0, 1, 1)), items }
  escribirJson(archivoPlan(slug), plan)
  return estadoAudio(slug, base)
}

/** Recibe un audio desde el navegador. Lo pesado se convierte a MP3. */
export async function recibirSonido (slug, nombre, flujo) {
  exigirProyecto(slug)
  const ext = path.extname(nombre || '').toLowerCase()
  if (!TIPOS.test(nombre || '')) throw new Error('Formato no reconocido. Sirven MP3, M4A, WAV, OGG, FLAC y AIFF.')
  const dir = dirSonidos(slug)
  const taller = dirMezclas(slug)      // fuera de git mientras no este completo
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(taller, { recursive: true })
  const temporal = path.join(taller, `subida-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${ext}`)
  try {
    const sale = fs.createWriteStream(temporal)
    let bytes = 0
    try {
      for await (const trozo of flujo) {
        bytes += trozo.length
        if (bytes > TOPE_BYTES) throw new Error('El audio pesa más de 60 MB')
        if (!sale.write(trozo)) await new Promise(resolve => sale.once('drain', resolve))
      }
    } finally { await new Promise(resolve => sale.end(resolve)) }
    const info = await sondear(temporal).catch(() => null)
    if (!info?.tieneAudio) throw new Error('Ese archivo no contiene audio que se pueda leer')

    const directo = DIRECTOS.test(ext) && bytes < 25 * 1048576
    const raiz = slugify(path.parse(nombre).name)
    const final = directo ? ext : '.mp3'
    let archivo = `${raiz}${final}`
    for (let n = 2; fs.existsSync(path.join(dir, archivo)); n++) archivo = `${raiz}-${n}${final}`
    const destino = path.join(dir, archivo)
    if (directo) fs.copyFileSync(temporal, destino)
    else {
      await correr(cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', temporal,
        '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '192k', destino])
    }
    return { archivo, duracion: r3((await sondear(destino)).duracion) }
  } finally { fs.rmSync(temporal, { force: true }) }
}

export function archivoSonido (slug, archivo) {
  const f = rutaSonido(slug, archivo)
  return fs.existsSync(f) ? f : null
}

/** Dibujo de la onda de un sonido, para verlo dentro de su bloque. */
export async function ondaSonido (slug, archivo) {
  const f = archivoSonido(slug, archivo)
  if (!f) throw new Error('no existe ese audio')
  const destino = path.join(dirMezclas(slug), 'ondas', `${path.basename(f)}.png`)
  if (fs.existsSync(destino) && fs.statSync(destino).mtimeMs > fs.statSync(f).mtimeMs) return destino
  fs.mkdirSync(path.dirname(destino), { recursive: true })
  await correr(cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', f,
    '-filter_complex', '[0:a:0]aformat=channel_layouts=mono,showwavespic=s=2400x60:colors=0x0d1016',
    '-frames:v', '1', destino])
  return destino
}

/**
 * Curva de volumen como WAV de baja frecuencia, que ffmpeg multiplica por el
 * sonido. Una expresion en el filtro no cabria en la linea de comandos de
 * Windows con cientos de tramos de voz.
 */
function escribirCurva (destino, item, voz) {
  const n = Math.ceil((item.out - item.in) * HZ_VOLUMEN) + 1
  const datos = Buffer.alloc(44 + n * 4)
  datos.write('RIFF', 0); datos.writeUInt32LE(36 + n * 4, 4); datos.write('WAVEfmt ', 8)
  datos.writeUInt32LE(16, 16); datos.writeUInt16LE(3, 20); datos.writeUInt16LE(1, 22)   // 3 = float
  datos.writeUInt32LE(HZ_VOLUMEN, 24); datos.writeUInt32LE(HZ_VOLUMEN * 4, 28)
  datos.writeUInt16LE(4, 32); datos.writeUInt16LE(32, 34)
  datos.write('data', 36); datos.writeUInt32LE(n * 4, 40)
  const cerca = item.bajarConVoz ? voz.filter(v => v.out > item.in - 2 && v.in < item.out + 2) : []
  for (let i = 0; i < n; i++) {
    const t = Math.min(item.in + i / HZ_VOLUMEN, item.out - 1e-6)
    datos.writeFloatLE(ganancia(item, cerca, t), 44 + i * 4)
  }
  fs.writeFileSync(destino, datos)
}

async function mezclar (slug, base) {
  const b = resolverBase(slug, base)
  const info = await sondear(b.video)
  const mezcla = leerMezcla(slug, base)
  if (!mezcla.items.length) throw new Error('No hay ningún audio colocado')
  const { voz } = referencias(slug, base, info.duracion)
  const huella = huellaRender(slug, base, mezcla, info, voz)
  const dir = dirMezclas(slug)
  const taller = path.join(dir, `taller-${b.salida}`)
  fs.mkdirSync(taller, { recursive: true })
  try {
    const formato = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo'
    const dur = r3(info.duracion)
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', b.video]
    const filtros = [info.tieneAudio
      ? `[0:a:0]${formato},volume=${mezcla.volumenVideo},apad,atrim=end=${dur}[base]`
      : `anullsrc=r=48000:cl=stereo,atrim=end=${dur},aformat=sample_fmts=fltp[base]`]
    mezcla.items.forEach((x, i) => {
      const f = archivoSonido(slug, x.archivo)
      if (!f) throw new Error(`Falta el archivo de audio: ${x.archivo}`)
      const curva = path.join(taller, `curva-${i}.wav`)
      escribirCurva(curva, x, voz)
      if (x.repetir) args.push('-stream_loop', '-1')
      args.push('-i', f, '-i', curva)
      const n = 1 + i * 2
      const desde = x.desde || 0
      const largo = r3(x.out - x.in)
      filtros.push(
        `[${n}:a:0]${formato},atrim=start=${desde}:end=${r3(desde + largo)},asetpts=PTS-STARTPTS[s${i}]`,
        `[${n + 1}:a]aresample=48000,pan=stereo|c0=c0|c1=c0,aformat=sample_fmts=fltp,atrim=end=${largo}[v${i}]`,
        `[s${i}][v${i}]amultiply,adelay=${Math.round(x.in * 1000)}:all=1[m${i}]`)
    })
    // El limitador solo actua si la suma se pasa: evita que reviente.
    filtros.push(`[base]${mezcla.items.map((_, i) => `[m${i}]`).join('')}amix=inputs=${mezcla.items.length + 1}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0[a]`)
    const temporal = path.join(taller, 'en-curso.mp4')
    await correr(cfg.ffmpeg, [...args, '-filter_complex', filtros.join(';'),
      '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
      '-t', String(dur), '-movflags', '+faststart', temporal])
    const archivo = await publicarVideo(temporal, dir, b.salida, huella)
    escribirJson(selloDe(slug, b.salida), { base, archivo, huella, creado: new Date().toISOString() })
    return path.join(dir, archivo)
  } finally { fs.rmSync(taller, { recursive: true, force: true }) }
}

/** Renderiza la mezcla guardada. Si cambia mientras tanto, vuelve a hacerlo. */
export async function renderizarAudio (slug, base) {
  for (;;) {
    const salida = await mezclar(slug, base)
    if (!(await estadoAudio(slug, base)).pendiente) return salida
  }
}

export async function lanzarAudio (slug, base) {
  const clave = `${slug}|${base}`
  resolverBase(slug, base)
  if (trabajos.get(clave)?.fase !== 'renderizando') {
    trabajos.set(clave, { fase: 'renderizando' })
    renderizarAudio(slug, base)
      .then(() => trabajos.set(clave, { fase: 'listo' }))
      .catch(e => {
        console.error(`[audio ${clave}]`, e.message)
        trabajos.set(clave, { fase: 'error', error: e.message.split(/\r?\n/).filter(Boolean).slice(-2).join(' ') })
      })
  }
  return estadoAudio(slug, base)
}
