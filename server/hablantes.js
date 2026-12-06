// Quien habla en cada momento (scripts/hablantes.py): mira la boca de cada
// persona en su recuadro de la pantalla partida y asigna cada palabra de la
// transcripcion a quien la esta diciendo. Escribe hablantes.json en el proyecto.
import fs from 'node:fs'
import path from 'node:path'
import { cfg, dirProyecto, RAIZ } from './config.js'
import { correr, leerJson } from './util.js'
import { leerMeta, entregas } from './proyectos.js'

const trabajos = new Map()

export const estadoHablantes = (slug) => trabajos.get(slug) || { fase: 'inactivo' }

/**
 * Recuadros de las personas: los que lleguen en la peticion o, si no, los de
 * la entrega mas reciente que tenga `fuente.personas` (el mismo recorte que ya
 * se usa para los clips apilados).
 */
export function personasDe (slug, pedidas) {
  if (Array.isArray(pedidas) && pedidas.length >= 2) return pedidas
  const lista = entregas(slug).slice()
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
  for (const e of lista) {
    const p = e.plan?.fuente?.personas
    if (Array.isArray(p) && p.length >= 2) return p
  }
  return null
}

export function lanzarHablantes (slug, { personas: pedidas } = {}) {
  if (trabajos.get(slug)?.fase === 'analizando') return estadoHablantes(slug)
  const meta = leerMeta(slug)
  if (!meta?.videoPath || !fs.existsSync(meta.videoPath)) throw new Error('no encuentro el video de este proyecto en esta máquina')
  if (!fs.existsSync(path.join(dirProyecto(slug), 'transcript.json'))) throw new Error('falta la transcripción')
  const personas = personasDe(slug, pedidas)
  if (!personas) {
    throw new Error('no sé dónde está cada persona: hace falta una entrega con fuente.personas (dos recuadros) o pasarlas en la petición')
  }

  trabajos.set(slug, { fase: 'analizando', progreso: 0, personas: personas.map(p => p.nombre) })
  const args = [path.join(RAIZ, 'scripts', 'hablantes.py'), meta.videoPath, dirProyecto(slug),
    '--personas', JSON.stringify(personas), '--ffmpeg', cfg.ffmpeg]
  correr(cfg.pythonHablantes || cfg.python, args, {
    onStderr: (t) => {
      const m = [...t.matchAll(/PROGRESO (\d+)/g)].pop()
      if (m) trabajos.set(slug, { ...trabajos.get(slug), progreso: Number(m[1]) })
      const listo = t.match(/Listo: (.*)/)
      if (listo) trabajos.set(slug, { ...trabajos.get(slug), resumen: listo[1].trim() })
    }
  }).then(() => {
    trabajos.set(slug, { ...trabajos.get(slug), fase: 'listo', progreso: 100 })
  }).catch((e) => {
    const err = String(e.message || e)
    const sinMp = /No module named ['"]?mediapipe/.test(err)
    trabajos.set(slug, {
      ...trabajos.get(slug),
      fase: 'error',
      error: sinMp
        ? 'Falta mediapipe en ese Python. Instálalo con: <python> -m pip install mediapipe==0.10.21 (y pon ese Python en PYTHON_HABLANTES)'
        : err.split(/\r?\n/).filter(Boolean).slice(-3).join(' ')
    })
  })
  return estadoHablantes(slug)
}

export const leerHablantes = (slug) => leerJson(path.join(dirProyecto(slug), 'hablantes.json'), null)
