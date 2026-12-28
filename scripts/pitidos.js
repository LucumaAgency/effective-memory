// Pitidos por consola. La app ya lo hace sola (ver server/pitidos.js); esto queda como respaldo.
//   npm run pitidos -- <proyecto>             muestra la lista (la crea si no existe)
//   npm run pitidos -- <proyecto> --render    la aplica -> renders/<slug>/pitidos/<slug>.mp4
//   npm run pitidos -- <proyecto> --rehacer   vuelve a buscar en la transcripcion (pisa la lista)
import { leerMeta } from '../server/proyectos.js'
import { leerPitidos, rehacerPitidos, renderizarPitidos, tramosActivos } from '../server/pitidos.js'

const args = process.argv.slice(2)
const slug = args.find(a => !a.startsWith('--'))
const salir = m => { console.error(m); process.exit(1) }
if (!slug) salir('Uso: npm run pitidos -- <proyecto> [--render] [--rehacer]')
if (!leerMeta(slug)) salir(`No existe el proyecto ${slug}`)
const reloj = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`
try {
  const plan = (!args.includes('--rehacer') && leerPitidos(slug)) || rehacerPitidos(slug)
  for (const x of plan.items) {
    console.log(`${x.activo === false ? '  no ' : '  si '} ${reloj(x.in)} - ${reloj(x.out)}  ${x.palabra || ''}${x.revisar ? `  (revisar: ${x.revisar})` : ''}`)
  }
  console.log(`${tramosActivos(plan).length} pitidos activos`)
  if (args.includes('--render')) console.log(`Listo: ${await renderizarPitidos(slug)}`)
} catch (e) { salir(e.message) }
