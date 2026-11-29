// Huecos: tramos donde HAY voz (no es silencio) pero la transcripcion no tiene
// ninguna palabra. Casi siempre es un "ehh", un "mmm", una respiracion fuerte o
// una palabra a medias: justo lo que Whisper borra al normalizar.
//
// Con faster-whisper los huecos casi no aparecen porque estira las palabras
// vecinas sobre el "ehh". Con TRANSCRIPTOR=whisperx cada palabra queda pegada a
// su audio y el "ehh" sale como hueco. Con TRANSCRIPTOR=timestamped ademas
// vienen las muletillas marcadas ("rellenos" en transcript.json).
//
// Todo en coordenadas del video ORIGINAL. No usa ningun modelo: solo cruza
// silencios.json con los tiempos de las palabras.
import path from 'node:path'
import { dirProyecto } from './config.js'
import { leerJson, escribirJson } from './util.js'

export const HUECO_MIN = 0.2   // menos que esto es la transicion normal entre palabras

/** Partes de [a, b] que no caen dentro de ningun silencio. */
function conVoz (a, b, silencios) {
  let partes = [[a, b]]
  for (const s of silencios) {
    if (s.out <= a || s.in >= b) continue
    partes = partes.flatMap(([x, y]) => {
      if (s.out <= x || s.in >= y) return [[x, y]]
      const r = []
      if (s.in > x) r.push([x, s.in])
      if (s.out < y) r.push([s.out, y])
      return r
    })
  }
  return partes.filter(([x, y]) => y - x > 0.01)
}

export function calcularHuecos (transcript, silencios, { min = HUECO_MIN } = {}) {
  const sil = silencios?.tramos || []
  const palabras = (transcript?.segmentos || []).flatMap(s => s.palabras || [])
    .filter(w => Number.isFinite(w.in) && Number.isFinite(w.out))
    .sort((x, y) => x.in - y.in)
  const tramos = []

  for (let i = 0; i < palabras.length - 1; i++) {
    const a = palabras[i], b = palabras[i + 1]
    if (b.in - a.out < min) continue
    for (const [x, y] of conVoz(a.out, b.in, sil)) {
      if (y - x < min) continue
      tramos.push({ in: +x.toFixed(3), out: +y.toFixed(3), dur: +(y - x).toFixed(3), tipo: 'hueco', antes: a.p, despues: b.p })
    }
  }

  // Muletillas que whisper-timestamped marco con [*]
  for (const r of transcript?.rellenos || []) {
    const cruzado = tramos.find(t => r.in < t.out && r.out > t.in)
    if (cruzado) { cruzado.tipo = 'relleno'; continue }   // el hueco era una muletilla confirmada
    const antes = [...palabras].reverse().find(w => w.out <= r.in + 0.05)
    const despues = palabras.find(w => w.in >= r.out - 0.05)
    tramos.push({ in: r.in, out: r.out, dur: +(r.out - r.in).toFixed(3), tipo: 'relleno', antes: antes?.p || '', despues: despues?.p || '' })
  }

  tramos.sort((x, y) => x.in - y.in)
  return { motor: transcript?.motor || 'faster', min, tramos }
}

export function escribirHuecos (slug) {
  const dir = dirProyecto(slug)
  const datos = calcularHuecos(
    leerJson(path.join(dir, 'transcript.json')),
    leerJson(path.join(dir, 'silencios.json'))
  )
  escribirJson(path.join(dir, 'huecos.json'), datos)
  return datos
}
