import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cfg, dirProyecto } from './config.js'
import { leerJson } from './util.js'
import { leerMeta } from './proyectos.js'
import { generarAss } from './subtitulos.js'
import { dirRenders } from './render.js'
import { leerPlanGraficos, generar as generarGrafico, faltanRecursos } from './graficos.js'

export const dirClips = (slug) => path.join(dirRenders(slug), 'clips')

const cola = new Map()   // slug -> { fase, i, total, actual, error }
export const estadoClips = (slug) => cola.get(slug) || { fase: 'inactivo' }

export function listarClipsRenderizados (slug) {
  const dir = dirClips(slug)
  if (!fs.existsSync(dir)) return []
  // El nombre lleva la entrega delante: los ids se repiten entre entregas y
  // sin esto la v3 pisaria los renders de la v2.
  return fs.readdirSync(dir).filter(f => f.endsWith('.mp4')).map(f => {
    const base = f.replace(/\.mp4$/, '')
    const i = base.indexOf('__')
    return {
      archivo: f,
      clave: base,
      entrega: i > 0 ? base.slice(0, i) : null,
      id: i > 0 ? base.slice(i + 2) : base,
      bytes: fs.statSync(path.join(dir, f)).size
    }
  })
}

/**
 * Correcciones de texto del proyecto (nombres propios que el ASR no puede saber)
 * mas las propias del plan. Se escriben una vez en correcciones.json y valen
 * para todo lo que se genere despues.
 */
export function correccionesDe (slug, plan = {}) {
  const propias = leerJson(path.join(dirProyecto(slug), 'correcciones.json'), null)
  const lista = Array.isArray(propias) ? propias : (propias?.reemplazos || [])
  return [...lista, ...(plan.correcciones || [])]
}

/** Lee clips.json de una entrega. */
export function leerPlan (slug, entrega) {
  const f = path.join(dirProyecto(slug), 'entregas', entrega, 'clips.json')
  return leerJson(f, null)
}

/**
 * Construye el filtro de video.
 *  - "apilado": corta a cada persona de la pantalla partida y los apila (2 cabezas parlantes).
 *  - "recorte": una sola persona a pantalla completa.
 */
export const par = (v) => Math.max(0, Math.round(Number(v) || 0) & ~1)

/**
 * @param ramas etiquetas de flujo ya derivadas de [0:v]. Si no se pasan, el
 *   filtro las crea el mismo. Usar [0:v] mas de una vez en el mismo grafo
 *   funciona en unas versiones de ffmpeg y revienta en otras, asi que la
 *   division se hace UNA sola vez, arriba.
 */
export function construirFiltro (plan, clip, ramas = null) {
  // Un clip puede pisar el encuadre del plan: en una entrevista a dos camaras,
  // los tramos donde solo habla uno piden un encuadre distinto.
  const formato = { ...(plan.formato || {}), ...(clip.formato || {}) }
  const fuente = clip.fuente || plan.fuente || {}
  const { ancho = 1080, alto = 1920 } = formato
  const c = fuente.contenido || { y: 0, alto: null }
  const personas = fuente.personas || []
  const disposicion = clip.disposicion || formato.disposicion || 'apilado'
  const altoFuente = c.alto || 0

  // Franjas de marca: `cabecera` arriba y `pie` abajo, de color liso. El video
  // ocupa lo que queda entre las dos. Sus `recortes` son logos sacados del
  // propio video fuente (a resolucion completa) y opcionalmente sin su fondo
  // (colorkey); destX/destY van en px absolutos del vertical.
  const cab = formato.cabecera || null
  const pie = formato.pie || null
  const altoCab = cab ? par(cab.alto) : 0
  const altoPie = pie ? par(pie.alto) : 0
  const altoV = alto - altoCab - altoPie
  const recs = [...(cab?.recortes || []), ...(pie?.recortes || [])]
  const nBase = ramasNucleo(disposicion)

  // Todas las copias de la fuente se sacan de un solo split (ver arriba).
  const pre = []
  if (!ramas) {
    const n = nBase + recs.length
    ramas = Array.from({ length: n }, (_, i) => `s${i}`)
    pre.push(n > 1 ? `[0:v]split=${n}${ramas.map(x => `[${x}]`).join('')}` : `[0:v]null[s0]`)
  }
  const hayFranjas = altoCab > 0 || altoPie > 0 || recs.length > 0
  const salida = hayFranjas ? 'nucleo' : 'v'

  const recorteDe = (p) =>
    `crop=${par(p.ancho)}:${par(p.alto ?? altoFuente)}:${par(p.x)}:${par(p.y ?? c.y)}`
  const partes = [...pre]

  if (disposicion === 'fondo') {
    // La franja util del video, nitida, sobre una copia de si misma ampliada y
    // difuminada. Para fuentes muy apaisadas donde recortar a 9:16 obligaria a
    // ampliar 5 veces. altoTira y tiraY son fracciones del area de video.
    const p = personas[clip.persona ?? 0] || personas[0] || { x: 0, ancho: ancho }
    const altoTira = par(altoV * (formato.altoTira ?? 0.32))
    const arriba = par(altoV * (formato.tiraY ?? 0.16))
    const fondoP = formato.fondoPersona ? { ...p, ...formato.fondoPersona } : p
    partes.push(
      `[${ramas[0]}]${recorteDe(fondoP)},scale=${ancho}:${altoV}:force_original_aspect_ratio=increase,` +
        `crop=${ancho}:${altoV},boxblur=24:2,eq=brightness=${formato.brilloFondo ?? -0.14}:saturation=0.8[bg]`,
      `[${ramas[1]}]${recorteDe(p)},scale=${ancho}:${altoTira}:force_original_aspect_ratio=increase,` +
        `crop=${ancho}:${altoTira}[fg]`,
      `[bg][fg]overlay=0:${arriba}[${salida}]`)
  } else if (disposicion === 'recorte') {
    const encuadre = clip.encuadre || plan.encuadre
    if (encuadre) {
      partes.push(`[${ramas[0]}]${filtroEncuadre(encuadre, clip, ancho, altoV)}[${salida}]`)
    } else {
      const p = personas[clip.persona ?? 0] || personas[0]
      partes.push(`[${ramas[0]}]${recorteDe(p)},` +
        `scale=${ancho}:${altoV}:force_original_aspect_ratio=increase,crop=${ancho}:${altoV}[${salida}]`)
    }
  } else {
    // "apilado": cada persona de la pantalla partida, una encima de otra.
    const a = par(altoV / 2)
    personas.slice(0, 2).forEach((p, i) => partes.push(`[${ramas[i]}]${recorteDe(p)},` +
      `scale=${ancho}:${a}:force_original_aspect_ratio=increase,crop=${ancho}:${a}[p${i}]`))
    partes.push(`[p0][p1]vstack=inputs=2,scale=${ancho}:${altoV},setsar=1[${salida}]`)
  }

  if (!hayFranjas) return partes.join(';')

  const color = (cab?.color || pie?.color || '#000000').replace('#', '0x')
  partes.push(`[nucleo]pad=${ancho}:${alto}:0:${altoCab}:color=${color}` +
    (cab && pie && pie.color && pie.color !== cab.color
      ? `,drawbox=x=0:y=${alto - altoPie}:w=${ancho}:h=${altoPie}:color=${pie.color.replace('#', '0x')}:t=fill`
      : '') + `,setsar=1[fr0]`)
  recs.forEach((q, i) => {
    const sinFondo = q.colorkey
      ? `,format=rgba,colorkey=${q.colorkey.replace('#', '0x')}:${q.similitud ?? 0.12}:${q.mezcla ?? 0.08}`
      : ''
    partes.push(`[${ramas[nBase + i]}]crop=${par(q.ancho)}:${par(q.alto)}:${par(q.x)}:${par(q.y)},` +
      `scale=-2:${par(q.destAlto)}${sinFondo}[lg${i}]`)
    partes.push(`[fr${i}][lg${i}]overlay=${Math.round(q.destX)}:${Math.round(q.destY)}[fr${i + 1}]`)
  })
  partes.push(`[fr${recs.length}]null[v]`)
  return partes.join(';')
}

const ramasNucleo = (disposicion) => disposicion === 'recorte' ? 1 : 2

/** Cuantas copias de la fuente pide construirFiltro (para el split de arriba). */
export function ramasBase (plan, clip) {
  const formato = { ...(plan.formato || {}), ...(clip.formato || {}) }
  const disposicion = clip.disposicion || formato.disposicion || 'apilado'
  return ramasNucleo(disposicion) +
    (formato.cabecera?.recortes?.length || 0) + (formato.pie?.recortes?.length || 0)
}

/**
 * Encuadre dinamico para una camara unica que se mueve (un recorrido, no una
 * videollamada): la ventana 9:16 SIGUE a quien habla y hace un zoom suave en
 * los momentos de enfasis. Todo en coordenadas del original, como siempre.
 *
 *   "encuadre": {
 *     "zoom": 1.18,                 // base: >1 recorta bordes (p.ej. rotulos quemados abajo)
 *     "anclaY": 0,                  // 0 = arriba fijo, 0.5 = centro, 1 = abajo
 *     "centros": [ { "t": 931.2, "x": 1150 }, { "t": 940, "x": 640 } ],   // x del sujeto en px del original
 *     "enfasis": [ { "in": 962.3, "out": 964.6, "zoom": 1.08, "rampa": 0.5 } ]
 *   }
 *
 * Entre dos centros se interpola linealmente (un paneo); dos centros a menos
 * de 0.15 s equivalen a un corte. El enfasis multiplica el zoom base y entra y
 * sale con una rampa, para que no se note como un salto.
 *
 * Implementacion: crop de tamaño fijo (sigue al sujeto) + zoompan (zoom y
 * escalado a la salida). Ver el comentario dentro de la funcion.
 */
function filtroEncuadre (enc, clip, ancho, alto) {
  const n = (v) => Number(v).toFixed(3)
  const t0 = clip.in
  const zoomBase = Number(enc.zoom) || 1
  const rampa = (x) => Math.max(0.05, Number(x?.rampa ?? enc.rampa ?? 0.5))
  const altoOrig = Number(enc.altoOriginal) || 1080
  const fps = Number(enc.fpsOriginal) || 30
  // zoompan no conoce t: lo deriva del numero de fotograma de entrada.
  const T = `(in/${n(fps)})`

  // Z: zoom base por los enfasis activos, con rampa de entrada y salida
  const partesZ = (enc.enfasis || [])
    .filter(e => e.out > e.in)
    .map(e => {
      const a = n(e.in - t0); const b = n(e.out - t0); const k = n((Number(e.zoom) || 1.08) - 1); const rp = n(rampa(e))
      return `${k}*clip((${T}-${a})/${rp},0,1)*clip((${b}-${T})/${rp},0,1)`
    })
  const Z = `(${n(zoomBase)}*(1+${partesZ.length ? partesZ.join('+') : '0'}))`

  // CX(t): centro horizontal interpolado entre los puntos dados (crop si conoce t)
  const centros = [...(enc.centros || [])]
    .map(c => ({ t: Number(c.t) - t0, x: Number(c.x) }))
    .filter(c => Number.isFinite(c.t) && Number.isFinite(c.x))
    .sort((a, b) => a.t - b.t)
  let CX
  if (!centros.length) CX = 'iw/2'
  else {
    const interp = (i) => {
      if (i >= centros.length - 1) return n(centros[i].x)
      const a = centros[i]; const b = centros[i + 1]
      const tramo = Math.max(0.001, b.t - a.t)
      const lineal = `(${n(a.x)}+(${n(b.x - a.x)})*clip((t-${n(a.t)})/${n(tramo)},0,1))`
      return `if(lt(t,${n(b.t)}),${lineal},${interp(i + 1)})`
    }
    CX = interp(0)
  }
  const anclaY = Math.min(1, Math.max(0, Number(enc.anclaY ?? 0.5)))

  // 1) crop de tamaño FIJO con la proporcion de salida, cuya x sigue al sujeto.
  // 2) zoompan hace el zoom dentro de esa ventana y escala a la salida.
  // Ningun filtro cambia de tamaño entre fotogramas: eso es lo que rompia en
  // algunas versiones de ffmpeg (scale eval=frame seguido de crop).
  const w9 = par(altoOrig * ancho / alto)
  return `crop=${w9}:${par(altoOrig)}:x='clip((${CX})-${w9 / 2},0,iw-${w9})':y=0,` +
    `zoompan=z='${Z}':x='iw/2-iw/zoom/2':y='(ih-ih/zoom)*${n(anclaY)}':` +
    `d=1:s=${ancho}x${alto}:fps=${n(fps)}`
}

const claveDe = (entrega, id) => `${entrega}__${id}`

/**
 * "tramos": partes del clip que SE QUEDAN, en coordenadas del original. Sirve
 * para cortar silencios o una toma repetida sin salir del clip, y asi poder
 * tener cortes y graficos en el mismo render.
 *
 *   { "id": "c01", "in": 0.4, "out": 54.2,
 *     "tramos": [ { "in": 0.4, "out": 6.8 }, { "in": 7.2, "out": 11.1 } ] }
 *
 * Devuelve una funcion que lleva un tiempo del original al del clip
 * renderizado (null si ese instante se elimino) y la duracion final. Sin
 * tramos es la resta de siempre.
 */
export function lineaDelClip (clip) {
  const tramos = (clip.tramos || [])
    .map(x => ({ in: Math.max(clip.in, Number(x.in)), out: Math.min(clip.out, Number(x.out)) }))
    .filter(x => x.out > x.in)
    .sort((a, b) => a.in - b.in)
  if (!tramos.length) {
    return { tramos: null, duracion: clip.out - clip.in, aClip: (t) => +(t - clip.in).toFixed(3) }
  }
  let acc = 0
  const mapa = tramos.map(x => { const m = { ...x, desde: acc }; acc += x.out - x.in; return m })
  const aClip = (t, { ajustar = false } = {}) => {
    for (const m of mapa) if (t >= m.in && t <= m.out) return +(m.desde + t - m.in).toFixed(3)
    if (!ajustar) return null
    // Un instante eliminado se lleva al inicio del tramo siguiente (o al final).
    const sig = mapa.find(m => m.in > t)
    return +(sig ? sig.desde : acc).toFixed(3)
  }
  return { tramos, duracion: acc, aClip }
}

/**
 * La transcripcion con las palabras de los tramos ya en el tiempo del clip.
 * Asi un subtitulo nunca muestra palabras que se cortaron.
 */
export function transcriptDelClip (transcript, linea, ajustes = []) {
  const palabras = []
  for (const s of transcript.segmentos || []) {
    for (const w0 of s.palabras || []) {
      // "ajustes": Whisper a veces marca una palabra tarde o temprano. Se mueve
      // aqui, sin tocar la transcripcion original.
      const aj = ajustes.find(a => w0.in >= a.in && w0.in <= a.out)
      const w = aj ? { ...w0, in: w0.in + Number(aj.mover), out: w0.out + Number(aj.mover) } : w0
      const medio = (w.in + w.out) / 2
      const t = linea.aClip(medio)
      if (t === null) continue
      const a = linea.aClip(w.in, { ajustar: true }); const b = linea.aClip(w.out, { ajustar: true })
      palabras.push({ ...w, in: Math.min(a, t), out: Math.max(b, t) })
    }
  }
  return { segmentos: [{ id: 0, in: 0, out: linea.duracion, palabras }] }
}

/**
 * Insertos de reaccion: durante esas ventanas la pantalla pasa a la vista
 * apilada de siempre, el que habla arriba y el otro abajo. Es el plano de
 * reaccion de toda la vida, sin salir del mismo archivo de video.
 *
 * Devuelve el trozo de filtro a encadenar y la etiqueta de salida.
 */
function filtroInsertos (plan, clip, entrada, ramas) {
  const insertos = (clip.insertos || []).filter(x => x.out > x.in)
  if (!insertos.length) return { cadena: '', salida: entrada }

  const formato = { ...(plan.formato || {}), ...(clip.formato || {}) }
  const fuente = clip.fuenteInserto || plan.fuente || {}
  const personas = fuente.personas || []
  if (personas.length < 2) return { cadena: '', salida: entrada }

  const { ancho = 1080, alto = 1920 } = formato
  const media = par(alto / 2)      // dos filas a pantalla completa
  const c = fuente.contenido || { y: 0, alto: 0 }
  const recorte = (p) =>
    `crop=${par(p.ancho)}:${par(p.alto ?? c.alto)}:${par(p.x)}:${par(p.y ?? c.y)}`

  const celda = (rama, p, etq) =>
    `[${rama}]${recorte(p)},scale=${ancho}:${media}:force_original_aspect_ratio=increase,` +
    `crop=${ancho}:${media}[${etq}]`
  const partes = [
    celda(ramas[0], personas[0], 'ia'),
    celda(ramas[1], personas[1], 'ib'),
    `[ia][ib]vstack=inputs=2[dividido]`
  ]
  // Una salida de filtro solo se puede consumir una vez: si hay varias
  // ventanas, hay que duplicar el flujo.
  if (insertos.length > 1) {
    partes.push(`[dividido]split=${insertos.length}` + insertos.map((_, i) => `[div${i}]`).join(''))
  }

  let ultima = entrada
  insertos.forEach((x, i) => {
    const fuenteDiv = insertos.length > 1 ? `div${i}` : 'dividido'
    const desde = +(x.in - clip.in).toFixed(3)
    const hasta = +(x.out - clip.in).toFixed(3)
    partes.push(`[${ultima}][${fuenteDiv}]overlay=0:0:` +
      `enable='between(t,${desde},${hasta})'[ins${i}]`)
    ultima = `ins${i}`
  })
  return { cadena: ';' + partes.join(';'), salida: ultima }
}

/** Gráficos de esta entrega que caen sobre este clip. */
function graficosDe (slug, entrega, clip) {
  const plan = leerPlanGraficos(slug, entrega)
  return (plan?.graficos || []).filter(g => g.clip === clip.id)
}

async function renderizarUno (slug, plan, clip, transcript, meta, entrega, avisar = () => {}) {
  const dir = dirClips(slug)
  fs.mkdirSync(dir, { recursive: true })
  const { ancho = 1080, alto = 1920 } = plan.formato || {}
  // El encuadre dinamico necesita la altura del original para convertir px.
  for (const e of [clip.encuadre, plan.encuadre]) {
    if (e && !e.altoOriginal) e.altoOriginal = meta.alto
    if (e && !e.fpsOriginal) e.fpsOriginal = meta.fps
  }

  // .ass propio del clip, con los tiempos rebasados a su inicio
  const clave = claveDe(entrega, clip.id)

  // "subtitulos": false en el plan (o en un clip suelto) los desactiva.
  const conSubtitulos = (clip.subtitulos ?? plan.subtitulos) !== false
  const ass = path.join(dir, `${clave}.ass`)
  const linea = lineaDelClip(clip)
  if (conSubtitulos) {
    const { texto } = generarAss(linea.tramos ? transcriptDelClip(transcript, linea, clip.ajustes || []) : transcript, {
      ...(linea.tramos
        ? { desde: 0, hasta: linea.duracion, origen: 0 }
        : { desde: clip.in, hasta: clip.out, origen: clip.in }),
      ancho, alto,
      estilo: { ...(plan.estilo || {}), ...(clip.estilo || {}) },
      correcciones: correccionesDe(slug, plan),
      // Mientras se ven las dos camaras, el subtitulo se va a la costura.
      centradoEn: (clip.insertos || []).filter(x => x.out > x.in)
    })
    fs.writeFileSync(ass, texto, 'utf8')
  } else if (fs.existsSync(ass)) {
    fs.unlinkSync(ass)
  }

  const salida = path.join(dir, `${clave}.mp4`)

  // Cada grafico entra como una entrada mas y se superpone en su ventana de tiempo,
  // que va en coordenadas del original igual que todo lo demas.
  const graficos = graficosDe(slug, entrega, clip)
  const entradas = []
  const disposicion = clip.disposicion || clip.formato?.disposicion || plan.formato?.disposicion || 'apilado'
  const hayInsertos = (clip.insertos || []).some(x => x.out > x.in)
  const nBase = ramasBase(plan, clip)
  const nRamas = nBase + (hayInsertos ? 2 : 0)
  const ramas = Array.from({ length: nRamas }, (_, i) => `r${i}`)

  // Con tramos, primero se pegan los pedazos que se quedan y todo lo demas
  // trabaja sobre ese flujo ya cortado.
  let cadena = ''
  let entradaVideo = '0:v'
  let salidaAudio = '0:a?'
  if (linea.tramos) {
    const fundido = Math.max(0, Math.min(plan.crossfade ?? 0.03, 0.2))
    linea.tramos.forEach((x, i) => {
      const a = (x.in - clip.in).toFixed(3); const b = (x.out - clip.in).toFixed(3)
      const d = x.out - x.in
      const fades = fundido > 0
        ? `,afade=t=in:st=0:d=${fundido},afade=t=out:st=${Math.max(0, d - fundido).toFixed(3)}:d=${fundido}`
        : ''
      cadena += `[0:v]trim=start=${a}:end=${b},setpts=PTS-STARTPTS[tv${i}];`
      cadena += `[0:a]atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS${fades}[ta${i}];`
    })
    cadena += linea.tramos.map((_, i) => `[tv${i}][ta${i}]`).join('') +
      `concat=n=${linea.tramos.length}:v=1:a=1[vcat0][acat];` +
      // concat deja la cadencia sin declarar y el codificador caia a 25 fps.
      `[vcat0]fps=${Number(meta.fps) || 30}[vcat];`
    entradaVideo = 'vcat'
    salidaAudio = '[acat]'
  }
  cadena += `[${entradaVideo}]split=${nRamas}${ramas.map(x => `[${x}]`).join('')};`
  cadena += construirFiltro(plan, clip, ramas.slice(0, nBase))   // termina en [v]
  let ultima = 'v'

  if (hayInsertos) {
    const ins = filtroInsertos(plan, clip, ultima, ramas.slice(nBase))
    cadena += ins.cadena
    ultima = ins.salida
  }

  // Los graficos van DEBAJO de los subtitulos: un b-roll a pantalla completa no
  // debe tapar el texto.
  // n cuenta las entradas de ffmpeg, que no coinciden con el indice del bucle
  // en cuanto se omite un grafico.
  let n = 0
  for (const g of graficos) {
    // Un grafico sin su imagen se omite: generarlo daria un WebM totalmente
    // transparente, y eso se compone como un rectangulo negro sobre el video.
    const faltan = faltanRecursos(slug, entrega, g)
    if (faltan.length) {
      console.log(`[${slug}] gráfico ${g.id} omitido, falta ${faltan.map(f => path.basename(f)).join(', ')}`)
      continue
    }
    // La ventana del grafico, ya en el tiempo del clip. Con tramos su duracion
    // es la que queda despues de los cortes, y asi se captura.
    const desde = linea.aClip(g.in, { ajustar: true })
    const hasta = linea.aClip(g.out, { ajustar: true })
    const gClip = linea.tramos ? { ...g, in: desde, out: hasta } : g
    const webm = await generarGrafico(slug, entrega, gClip,
      { alAvanzar: (pc) => avisar(`gráfico ${g.id}`, pc) })
    // El decodificador vp9 nativo ignora el canal alfa (lo transparente sale
    // negro); libvpx-vp9 si lo lee. Va antes de su -i porque es opcion de entrada.
    entradas.push('-c:v', 'libvpx-vp9', '-i', webm)
    n++
    // setpts retrasa el grafico hasta su momento; sin esto empezaria en el
    // segundo 0 del clip y ya habria terminado cuando toca mostrarlo.
    cadena += `;[${n}:v]setpts=PTS+${desde}/TB[g${n}]`
    cadena += `;[${ultima}][g${n}]overlay=${g.x || 0}:${g.y || 0}:` +
      `enable='between(t,${desde},${hasta})':eof_action=pass[vg${n}]`
    ultima = `vg${n}`
  }

  // "congelar": desde ese segundo (del original) hasta el final del clip la
  // imagen se queda quieta en el ultimo fotograma previo, pero el audio sigue.
  // Sirve cuando la frase termina unas decimas DESPUES del cambio de plano: sin
  // esto, o se corta la palabra o se cuela la escena siguiente.
  const congelar = Number(clip.congelar)
  if (Number.isFinite(congelar) && congelar > clip.in && congelar < clip.out) {
    const fps = Number(meta.fps) || 30
    const primero = Math.max(1, Math.round(linea.aClip(congelar, { ajustar: true }) * fps))
    const ultimo = Math.round(linea.duracion * fps) + 2
    // freezeframes toma dos entradas: el flujo a congelar y el de donde saca el fotograma.
    cadena += `;[${ultima}]split=2[cg0][cg1];[cg0][cg1]freezeframes=first=${primero}:last=${ultimo}:replace=${primero - 1}[vcg]`
    ultima = 'vcg'
  }

  cadena += conSubtitulos ? `;[${ultima}]ass=${clave}.ass[vout]` : `;[${ultima}]copy[vout]`

  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(clip.in), '-t', String(Math.max(0.5, clip.out - clip.in)),
    '-i', meta.videoPath,
    ...entradas,
    '-filter_complex', cadena, '-map', '[vout]', '-map', salidaAudio,
    '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    salida
  ]
  const duracionClip = Math.max(0.5, linea.duracion)

  await new Promise((resolve, reject) => {
    const p = spawn(cfg.ffmpeg, args, { cwd: dir, windowsHide: true })
    let err = ''
    p.stdout.on('data', d => {
      const m = /out_time_ms=(\d+)/.exec(d.toString())
      if (m) avisar('renderizando', Math.min(99, (Number(m[1]) / 1e6 / duracionClip) * 100))
    })
    p.stderr.on('data', d => { err += d })
    p.on('error', e => reject(new Error(`no se pudo ejecutar ffmpeg: ${e.message}`)))
    p.on('close', code => {
      if (code === 0) return resolve()
      const registro = path.join(dir, `${clave}.log`)
      fs.writeFileSync(registro, `${cfg.ffmpeg} ${args.join(' ')}\n\n${err}`, 'utf8')
      const lineas = err.split(/\r?\n/).filter(Boolean)
      // La primera linea que menciona un error suele ser la causa; la cola es consecuencia.
      const causa = lineas.find(l => /error|invalid|no such|failed|unable|cannot/i.test(l)) || lineas[0]
      reject(new Error(`${causa || `ffmpeg codigo ${code}`}  ·  log completo en ${registro}`))
    })
  })
  return salida
}

const ATASCO_MS = 10 * 60 * 1000

export function renderizarClips (slug, { entrega, ids = null }) {
  const previo = cola.get(slug)
  // Si un render murio de forma rara, el estado se quedaria en "renderizando"
  // para siempre y los botones bloqueados. Pasados 10 minutos sin avanzar, seguimos.
  if (previo?.fase === 'renderizando' && Date.now() - (previo.latido || 0) < ATASCO_MS) {
    return estadoClips(slug)
  }

  const plan = leerPlan(slug, entrega)
  if (!plan) throw new Error(`la entrega ${entrega} no tiene clips.json`)
  const meta = leerMeta(slug)
  const transcript = leerJson(path.join(dirProyecto(slug), 'transcript.json'), { segmentos: [] })
  if (!meta || !fs.existsSync(meta.videoPath)) throw new Error('no encuentro el video original')

  const lista = (plan.clips || []).filter(c => !ids || ids.includes(c.id))
  if (!lista.length) throw new Error('no hay clips que renderizar')

  cola.set(slug, { fase: 'renderizando', i: 0, total: lista.length, actual: lista[0].id, entrega, latido: Date.now() })
  ;(async () => {
    for (let i = 0; i < lista.length; i++) {
      cola.set(slug, { fase: 'renderizando', i, total: lista.length, actual: lista[i].id, entrega, paso: 'preparando', pc: 0, latido: Date.now() })
      try {
        await renderizarUno(slug, plan, lista[i], transcript, meta, entrega, (paso, pc) => {
          const t = cola.get(slug)
          if (t?.fase === 'renderizando') cola.set(slug, { ...t, paso, pc: Math.round(pc), latido: Date.now() })
        })
      } catch (e) {
        cola.set(slug, { fase: 'error', i, total: lista.length, actual: lista[i].id, entrega, error: e.message })
        return
      }
    }
    cola.set(slug, { fase: 'listo', i: lista.length, total: lista.length })
  })()

  return estadoClips(slug)
}
