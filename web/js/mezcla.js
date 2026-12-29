// Volumen de cada audio en cada instante. Lo usan la previa del navegador Y el
// render del servidor: con una sola formula, lo que se oye al editar es lo que sale.

const ANTES = 0.25      // la musica empieza a bajar un poco antes de la voz
const DESPUES = 0.35    // y espera un poco antes de volver a subir
const RAMPA = 0.35
export const ATENUACION = 0.25

/** Cuanto baja la musica por la voz: 1 = nada, "atenuacion" = del todo. */
export function factorVoz (voz, t, atenuacion = ATENUACION) {
  let f = 1
  for (const v of voz) {
    const ini = v.in - ANTES, fin = v.out + DESPUES
    if (t <= ini - RAMPA) break                      // ordenados: lo que sigue es posterior
    if (t >= fin + RAMPA) continue
    const cerca = t < ini ? (t - ini + RAMPA) / RAMPA : t > fin ? 1 - (t - fin) / RAMPA : 1
    f = Math.min(f, 1 - (1 - atenuacion) * cerca)
  }
  return f
}

/** Volumen (0 a 1) de un audio en el segundo t de la pieza. */
export function ganancia (item, voz, t) {
  if (t < item.in || t >= item.out) return 0
  let g = item.volumen ?? 1
  if (item.entrada > 0) g *= Math.min(1, (t - item.in) / item.entrada)
  if (item.salida > 0) g *= Math.min(1, (item.out - t) / item.salida)
  return item.bajarConVoz ? g * factorVoz(voz, t, item.atenuacion ?? ATENUACION) : g
}

/** Segundo del archivo que suena en el segundo t de la pieza. */
export function posicion (item, t, duracionArchivo) {
  const p = (item.desde || 0) + t - item.in
  return item.repetir && duracionArchivo > 0 ? p % duracionArchivo : p
}
