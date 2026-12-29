import { api, mmss, FASES, escapar } from './comun.js'
import { crearTimeline } from './timeline.js'
import { montarAudio } from './audio.js'
import { montarEscenario, montarGraficos, montarSubtitulos } from './vivo.js'

const $ = (s) => document.querySelector(s)
const slug = new URLSearchParams(location.search).get('p')
const video = $('#video')
let D = null
let duracion = 0

// Quien habla: un color por persona, el mismo en la timeline y en la transcripcion.
const COLORES_HABLANTE = ['#3b82f6', '#f59e0b', '#10b981', '#ec4899']
const colorHablante = (i) => COLORES_HABLANTE[i % COLORES_HABLANTE.length]

const pct = (t) => duracion ? (t / duracion) * 100 : 0

async function cargar () {
  D = await api(`/api/proyectos/${encodeURIComponent(slug)}`)
  duracion = D.meta?.duracion || video.duration || 0
  $('#titulo').textContent = D.meta?.titulo || slug
  $('#chipFase').textContent = FASES[D.estado.fase] || D.estado.fase
  if (!video.dataset.fuente) cambiarFuente()
  $('#rTotal').textContent = mmss(duracion)

  if (D.meta && !D.meta.videoPath) {
    $('#aviso').innerHTML = '<div class="aviso">Este proyecto no tiene ruta de video.</div>'
  } else if (D.estado.fase === 'error') {
    $('#aviso').innerHTML = `<div class="aviso"><b>El ingest falló.</b><br>${escapar(D.estado.error || '')}
      <div style="margin-top:9px"><button id="btnReintentar">Reintentar ingest</button></div></div>`
    $('#btnReintentar').onclick = async () => {
      await api(`/api/proyectos/${slug}/ingest`, { method: 'POST' })
      setTimeout(cargar, 400)
    }
  } else if (D.estado.fase === 'sin-ingest') {
    $('#aviso').innerHTML = `<div class="aviso">Este proyecto no se ha procesado todavía.
      <div style="margin-top:9px"><button id="btnIngest">Procesar ahora</button></div></div>`
    $('#btnIngest').onclick = async () => {
      await api(`/api/proyectos/${slug}/ingest`, { method: 'POST' }); setTimeout(cargar, 500)
    }
  } else if (D.estado.fase !== 'listo') {
    const mins = D.estado.desde ? Math.round((Date.now() - D.estado.desde) / 60000) : null
    const llevando = mins != null ? ` · lleva ${mins} min` : ''
    const nota = D.estado.fase === 'descargando-modelo'
      ? 'La primera vez baja el modelo (unos cientos de MB). No hay barra porque no reporta progreso.'
      : D.estado.fase === 'transcribiendo'
        ? 'Sin GPU esto puede tardar bastante en un video largo.'
        : 'Puedes ver el video y comentar mientras tanto.'
    $('#aviso').innerHTML = `<div class="aviso">Procesando: ${FASES[D.estado.fase] || D.estado.fase} ${Math.round(D.estado.progreso)}%${llevando}.<br>${nota}</div>`
    // Solo se repite mientras haya algo en curso: antes un proyecto sin ingestar
    // recargaba la pagina cada 2s para siempre y borraba lo que tuvieras abierto.
    setTimeout(cargar, 2000)
  } else $('#aviso').innerHTML = ''

  // La entrega visible se decide antes de pintar: la timeline la necesita y se
  // dibuja primero.
  const conPlan = entregasConClips()
  if (!conPlan.some(e => e.version === entregaVisible)) {
    entregaVisible = conPlan.length ? conPlan[conPlan.length - 1].version : null
  }

  pintarPista(); pintarComs(); pintarSilencios(); pintarHablantes(); pintarTranscripcion(); pintarEntregas(); pintarClips(); pintarCortes(); pintarPitidos()
  seguirRender().catch(() => {})
}

let tl = null

// Tiempos del original. La version con pitidos los comparte; las demas fuentes no.
const mismosTiempos = () => !$('#fuente').value || $('#fuente').value === 'pitidos'
function irA (t) {
  if (!mismosTiempos()) { $('#fuente').value = ''; cambiarFuente() }
  video.currentTime = t
}

function pintarPista () {
  const dur = duracion || D.meta?.duracion || 0
  if (!tl) {
    tl = crearTimeline(document.getElementById('tl'), {
      duracion: dur,
      onda: D.meta?.tieneAudio === false ? null : `/api/proyectos/${encodeURIComponent(slug)}/onda.png`,
      alBuscar: irA
    })
  }

  const entrega = (D.entregas || []).find(e => e.version === entregaVisible)
  const pistas = []

  if (entrega?.plan?.clips?.length) {
    pistas.push({
      etiqueta: `clips ${entrega.version}`,
      items: entrega.plan.clips.map(c => ({ id: c.id, in: c.in, out: c.out, titulo: c.titulo || c.id, color: 'var(--acento)' })),
      alEditar: async (item) => {
        try {
          await api(`/api/proyectos/${slug}/entregas/${encodeURIComponent(entrega.version)}/clips/${encodeURIComponent(item.id)}`,
            { method: 'PATCH', body: JSON.stringify({ in: item.in, out: item.out }) })
          cargar()
        } catch (e) { alert(e.message); cargar() }
      }
    })
  }

  if (entrega?.graficos?.graficos?.length) {
    pistas.push({
      etiqueta: 'gráficos',
      items: entrega.graficos.graficos.map(g => ({ id: g.id, in: g.in, out: g.out, titulo: g.id, color: 'var(--grafico)' })),
      alEditar: async (item) => {
        try {
          await api(`/api/proyectos/${slug}/entregas/${encodeURIComponent(entrega.version)}/graficos/${encodeURIComponent(item.id)}`,
            { method: 'PATCH', body: JSON.stringify({ in: item.in, out: item.out }) })
          cargar()
        } catch (e) { alert(e.message); cargar() }
      }
    })
  }

  const hab = D.hablantes?.tramos || []
  if (hab.length) {
    pistas.push({
      etiqueta: 'quién habla',
      soloLectura: true,
      items: hab.map((x, i) => ({ id: `h${i}`, in: x.in, out: x.out, titulo: x.nombre, color: colorHablante(x.persona) }))
    })
  }

  const coms = (D.comentarios?.items || [])
  if (coms.length) {
    pistas.push({
      etiqueta: 'comentarios',
      items: coms.map(c => ({ id: c.id, in: c.t, out: c.tEnd || c.t + 0.6, titulo: c.texto.slice(0, 40), color: `var(--${c.tipo})` })),
      alEditar: async (item) => {
        await api(`/api/proyectos/${slug}/comentarios/${item.id}`,
          { method: 'PATCH', body: JSON.stringify({ t: item.in }) })
        cargar()
      }
    })
  }

  tl.configurar({
    duracion: dur,
    palabras: (D.transcript?.segmentos || []).flatMap(s => s.palabras || []),
    fondos: {
      silencios: D.silencios?.tramos || [],
      huecos: D.huecos?.tramos || [],
      voz: (D.transcript?.segmentos || []).map(s => ({ in: s.in, out: s.out }))
    },
    pistas
  })
}

function pintarComs () {
  const items = D.comentarios?.items || []
  $('#coms').innerHTML = items.length ? items.map(c => `
    <div class="com ${c.tipo} ${c.estado === 'resuelto' ? 'resuelto' : ''}">
      <div class="cab">
        <span class="t" data-t="${c.t}">${mmss(c.t)}</span>
        <span class="meta">${c.tipo}</span>
        ${c.clip ? `<span class="insignia">${escapar(c.clip)}</span>` : ''}
        <span class="acc">
          <button data-accion="estado" data-id="${c.id}">${c.estado === 'resuelto' ? 'reabrir' : 'resolver'}</button>
          <button data-accion="borrar" data-id="${c.id}">✕</button>
        </span>
      </div>
      <div>${escapar(c.texto)}</div>
    </div>`).join('') : '<div class="vacio">Sin comentarios todavía.</div>'

  $('#coms').querySelectorAll('.t').forEach(el =>
    el.onclick = () => { video.currentTime = Number(el.dataset.t); video.play() })
  $('#coms').querySelectorAll('[data-accion]').forEach(b => b.onclick = async () => {
    const c = items.find(x => x.id === b.dataset.id)
    if (b.dataset.accion === 'borrar') {
      await api(`/api/proyectos/${slug}/comentarios/${c.id}`, { method: 'DELETE' })
    } else {
      await api(`/api/proyectos/${slug}/comentarios/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ estado: c.estado === 'resuelto' ? 'abierto' : 'resuelto' })
      })
    }
    cargarReferencias()
cargarPresets()
cargar()
  })
}

function pintarSilencios () {
  const t = D.silencios?.tramos || []
  if (!$('#umbral').value) $('#umbral').value = D.silencios?.umbralDb ?? -32
  if (!$('#minSil').value) $('#minSil').value = D.silencios?.duracionMin ?? 0.35
  const total = t.reduce((s, x) => s + x.dur, 0)
  $('#sil').innerHTML = t.length
    ? `<p>${t.length} tramos · ${total.toFixed(1)}s en total (${duracion ? Math.round(total / duracion * 100) : 0}% del video)</p>` +
      t.slice(0, 12).map(s => `<div><a href="#" data-t="${s.in}">${mmss(s.in)}</a> · ${s.dur.toFixed(2)}s</div>`).join('') +
      (t.length > 12 ? `<div style="margin-top:6px">…y ${t.length - 12} más</div>` : '')
    : 'Nada detectado todavía.'
  // Huecos: hay voz pero ninguna palabra. Suele ser un "ehh" o una palabra que
  // Whisper ubico tarde. Clic para ir y, si es un ehh, marcarlo con C.
  const h = D.huecos?.tramos || []
  if (h.length) {
    $('#sil').innerHTML += `<p style="margin-top:10px">${h.length} huecos con voz sin palabras (posibles "ehh") · motor ${escapar(D.huecos.motor || 'faster')}</p>` +
      h.map(x => `<div><a href="#" data-t="${Math.max(0, x.in - 0.5)}">${mmss(x.in)}</a> · ${x.dur.toFixed(2)}s · ${escapar(x.antes)} → ${escapar(x.despues)}${x.tipo === 'relleno' ? ' · muletilla' : ''}</div>`).join('')
  }
  $('#sil').querySelectorAll('a').forEach(a => a.onclick = (e) => {
    e.preventDefault(); video.currentTime = Number(a.dataset.t)
  })
}

async function recalcularSilencios () {
  const b = $('#btnSil'); b.disabled = true; b.textContent = 'Calculando…'
  try {
    const r = await api(`/api/proyectos/${slug}/silencios`, {
      method: 'POST',
      body: JSON.stringify({ umbralDb: Number($('#umbral').value), duracionMin: Number($('#minSil').value) })
    })
    alert(`${r.tramos} tramos · ${r.segundos}s en total con umbral ${r.umbralDb} dB y mínimo ${r.duracionMin}s`)
    cargar()
  } catch (e) { alert(e.message) } finally { b.disabled = false; b.textContent = 'Recalcular' }
}
$('#btnSil').onclick = recalcularSilencios

function pintarCortes () {
  const conCortes = (D.entregas || []).filter(e => e.cortes?.conservar?.length)
  const panel = $('#panelCortes')
  if (!conCortes.length) { panel.style.display = 'none'; return }
  panel.style.display = ''

  $('#cortes').innerHTML = conCortes.map(e => {
    const final = e.cortes.conservar.reduce((s, x) => s + (x.out - x.in), 0)
    const quita = (D.meta?.duracion || 0) - final
    return `<div style="margin-bottom:11px">
      <b style="color:var(--texto)">${escapar(e.version)}</b> · ${e.cortes.conservar.length} tramos
      <div>Quedaría en ${mmss(final)}, quita ${quita.toFixed(1)}s${
        e.cortes.subtitulos ? ' · con subtítulos quemados' : ''}</div>
      <div class="fila" style="margin-top:7px">
        <button data-cortes="${escapar(e.version)}">Aplicar cortes</button>
      </div>
    </div>`
  }).join('')

  $('#cortes').querySelectorAll('[data-cortes]').forEach(b => b.onclick = async () => {
    $('#cortesEstado').innerHTML = ''
    try {
      await api(`/api/proyectos/${slug}/cortes`, { method: 'POST', body: JSON.stringify({ entrega: b.dataset.cortes }) })
      seguirCortes()
    } catch (e) {
      $('#cortesEstado').innerHTML = `<div style="color:var(--corte)">${escapar(e.message)}</div>`
    }
  })
  seguirCortes().catch(() => {})
}

let temporizadorCortes = null
async function seguirCortes () {
  clearTimeout(temporizadorCortes)
  const r = await api(`/api/proyectos/${slug}/cortes/estado`)
  const caja = $('#cortesEstado')
  if (r.fase === 'aplicando') {
    caja.innerHTML = `<div>Aplicando cortes de ${escapar(r.entrega || '')}: ${r.tramos} tramos, ${mmss(r.duracionFinal || 0)} finales…</div>
      <div class="barra"><i style="width:${r.progreso || 0}%"></i></div>`
    temporizadorCortes = setTimeout(seguirCortes, 1200)
  } else if (r.fase === 'error') {
    caja.innerHTML = `<div style="color:var(--corte)">Falló: ${escapar(r.error || '')}</div>`
  } else caja.innerHTML = ''
  $('#cortes').querySelectorAll('[data-cortes]').forEach(b => { b.disabled = r.fase === 'aplicando' })
  cortesHechos = r.hechos || []
  pintarFuentes(ultimasPreviews, r.fase === 'listo' ? `cortes:${r.entrega}` : null)
}

function etiquetaHablante (s) {
  const h = D.hablantes
  const x = h?.segmentos?.find(y => y.id === s.id)
  if (!x || x.persona == null) return ''
  const nombre = h.personas?.[x.persona]?.nombre || `Persona ${x.persona + 1}`
  return `<b style="color:${colorHablante(x.persona)};margin-right:6px" title="${x.mixto ? 'hablan los dos en esta frase' : ''}">` +
    `${escapar(nombre.split(' ')[0])}${x.mixto ? ' +' : ''}</b>`
}

function pintarHablantes () {
  const h = D.hablantes
  const b = $('#btnHab')
  if (!b.disabled) b.textContent = h ? 'Volver a detectar' : 'Detectar quién habla'
  if (!h?.tramos) {
    $('#hab').innerHTML = 'Sin detectar. Usa los recuadros de cada persona de la última entrega con clips.'
    return
  }
  const tot = {}
  for (const t of h.tramos) tot[t.persona] = (tot[t.persona] || 0) + (t.out - t.in)
  $('#hab').innerHTML = (h.personas || []).map((p, i) =>
    `<div><b style="color:${colorHablante(i)}">${escapar(p.nombre || `Persona ${i + 1}`)}</b> · ${mmss(tot[i] || 0)} hablando` +
    (h.sinCara?.[i] > 0.2 ? ` · <span style="color:var(--corte)">sin cara en el ${Math.round(h.sinCara[i] * 100)}%: revisa su recuadro</span>` : '') +
    '</div>').join('') + `<div style="margin-top:6px">${h.tramos.length} turnos de palabra</div>`
}

// --- pitidos ---
let pit = null            // copia editable de pitidos.json
let pitSucio = false      // con cambios sin guardar no se pisa al recargar datos
let pitHecho = null
let pitElegido = false
let temporizadorPit = null

function pintarPitidos () {
  if (!pitSucio) pit = structuredClone(D.pitidos)
  const visible = !!pit || /^en/i.test(D.transcript?.idioma || '')
  $('#panelPitidos').style.display = visible ? '' : 'none'
  if (!visible) return
  const items = pit?.items || []
  if (document.activeElement !== $('#pitVol')) $('#pitVol').value = pit?.volumen ?? 0.1
  $('#pitidos').innerHTML = items.length
    ? items.map((x, i) => `<div class="pit${x.activo === false ? ' apagado' : ''}" data-i="${i}">
        <input type="checkbox" ${x.activo === false ? '' : 'checked'} title="Con pitido">
        <button data-oir title="Escuchar desde un segundo antes">▶ ${mmss(x.in)} ${escapar(x.palabra || 'pitido')}</button>
        <input type="number" data-k="in" step="0.02" min="0" value="${x.in}" title="inicio (s)">
        <input type="number" data-k="out" step="0.02" min="0" value="${x.out}" title="final (s)">
        <button data-quitar title="Quitar de la lista">&#10005;</button>
        ${x.revisar ? `<div class="meta">revisar: ${escapar(x.revisar)}</div>` : ''}
      </div>`).join('')
    : '<div class="meta">No se encontró ninguna palabrota. Escúchalo una vez: puedes añadir pitidos a mano.</div>'
  $('#pitidos').querySelectorAll('.pit').forEach(f => {
    const x = items[Number(f.dataset.i)]
    f.querySelector('[type=checkbox]').onchange = e => { x.activo = e.target.checked; delete x.revisar; tocarPitidos() }
    f.querySelectorAll('[data-k]').forEach(n => {
      n.onchange = () => { x[n.dataset.k] = n.value === '' ? null : Number(n.value); delete x.revisar; tocarPitidos(false) }
    })
    f.querySelector('[data-oir]').onclick = () => { irA(Math.max(0, (x.in || 0) - 1)); video.play() }
    f.querySelector('[data-quitar]').onclick = () => { items.splice(items.indexOf(x), 1); tocarPitidos() }
  })
  seguirPitidos().catch(() => {})
}

function tocarPitidos (repintar = true) {
  pitSucio = true
  if (repintar) pintarPitidos()
  else textoPitidos({})
}

function textoPitidos (r) {
  $('#btnPitGuardar').textContent = pitSucio ? 'Guardar y renderizar' : 'Renderizar de nuevo'
  $('#btnPitGuardar').disabled = !pitSucio && !r.pendiente
  $('#pitEstado').innerHTML = pitSucio
    ? '<span style="color:var(--subtitulo)">Hay cambios sin guardar.</span>'
    : r.fase === 'renderizando' ? 'Renderizando con pitidos…'
      : r.fase === 'error' ? `<span style="color:var(--corte)">Falló: ${escapar(r.error || '')}</span>`
        : r.pendiente ? 'La lista cambió desde el último render.'
          : !r.activos ? 'Sin pitidos activos: sirve el video original.'
            : `<span style="color:var(--ok)">Listo:</span> <code style="word-break:break-all">renders/${escapar(slug)}/pitidos/${escapar(r.hecho?.archivo || '')}</code>`
}

async function seguirPitidos () {
  clearTimeout(temporizadorPit)
  const r = await api(`/api/proyectos/${slug}/pitidos/estado`)
  clearTimeout(temporizadorPit)
  textoPitidos(r)
  if (r.fase === 'renderizando') { temporizadorPit = setTimeout(seguirPitidos, 1000); return }
  const vigente = r.hecho && !r.pendiente && r.activos ? r.hecho : null
  const nuevo = vigente && vigente.creado !== pitHecho?.creado
  pitHecho = vigente
  pintarFuentes(ultimasPreviews, nuevo && (!pitElegido || mismosTiempos()) ? 'pitidos' : null)
  if (vigente) pitElegido = true
}

async function enviarPitidos (ruta, opciones) {
  $('#btnPitGuardar').disabled = true
  // Soltar el archivo: Windows no deja reemplazar un video que se esta leyendo.
  if ($('#fuente').value === 'pitidos') { $('#fuente').value = ''; cambiarFuente() }
  try {
    const r = await api(`/api/proyectos/${slug}/${ruta}`, opciones)
    pitSucio = false
    D.pitidos = r.plan
  } catch (e) { alert(e.message) }
  pintarPitidos()
}

$('#btnPitGuardar').onclick = () => enviarPitidos('pitidos', {
  method: 'PUT', body: JSON.stringify({ items: pit?.items || [], volumen: $('#pitVol').value })
})
$('#btnPitBuscar').onclick = () => {
  if (pit?.items?.length && !confirm('Se reemplaza la lista actual, incluidos los ajustes hechos a mano. ¿Seguir?')) return
  enviarPitidos('pitidos/buscar', { method: 'POST' })
}
$('#btnPitAnadir').onclick = () => {
  if (!mismosTiempos()) { alert('Cambia a "Video original" o "con pitidos" para añadir un pitido.'); return }
  video.pause()
  const t = +video.currentTime.toFixed(2)
  pit ||= { volumen: 0.1, items: [] }
  pit.items.push({ palabra: 'a mano', in: t, out: +Math.min(duracion || Infinity, t + 0.4).toFixed(2), activo: true })
  pit.items.sort((a, b) => a.in - b.in)
  tocarPitidos()
}
$('#pitVol').onchange = () => { pit ||= { items: [] }; pit.volumen = Number($('#pitVol').value); tocarPitidos(false) }
window.addEventListener('beforeunload', e => { if (pitSucio) e.preventDefault() })

let temporizadorHab = null
async function seguirHablantes () {
  clearTimeout(temporizadorHab)
  const r = await api(`/api/proyectos/${slug}/hablantes/estado`)
  const b = $('#btnHab')
  if (r.fase === 'analizando') {
    b.disabled = true; b.textContent = `Analizando… ${r.progreso || 0}%`
    temporizadorHab = setTimeout(seguirHablantes, 1500)
    return
  }
  b.disabled = false; b.textContent = D?.hablantes ? 'Volver a detectar' : 'Detectar quién habla'
  if (r.fase === 'error') $('#hab').innerHTML = `<div style="color:var(--corte)">Falló: ${escapar(r.error || '')}</div>`
  if (r.fase === 'listo' && b.dataset.esperando) { delete b.dataset.esperando; cargar() }
}

$('#btnHab').onclick = async () => {
  try {
    $('#btnHab').dataset.esperando = '1'
    await api(`/api/proyectos/${slug}/hablantes`, { method: 'POST', body: JSON.stringify({}) })
    seguirHablantes()
  } catch (e) { alert(e.message) }
}
seguirHablantes().catch(() => {})

function pintarTranscripcion () {
  const segs = D.transcript?.segmentos || []
  $('#tr').innerHTML = segs.length
    ? segs.map(s => `<p data-in="${s.in}" data-out="${s.out}"><span>${mmss(s.in)}</span>${etiquetaHablante(s)}${escapar(s.texto)}</p>`).join('')
    : '<div class="vacio">Sin transcripción todavía.</div>'
  $('#tr').querySelectorAll('p').forEach(p =>
    p.onclick = () => { video.currentTime = Number(p.dataset.in); video.play() })
}

function pintarEntregas () {
  if (!D.entregas?.length) {
    $('#entregas').innerHTML = 'Ninguna todavía. Pide una revisión y luego usa “Traer entrega” en la portada.'
    return
  }
  $('#entregas').innerHTML = D.entregas.map(e => {
    const tieneSubs = e.archivos.some(a => a.endsWith('.ass') || a.endsWith('.srt'))
    return `<div style="margin-bottom:13px;padding-bottom:11px;border-bottom:1px solid var(--linea)">
      <b style="color:var(--texto)">${escapar(e.version)}</b>
      <div>${e.archivos.map(escapar).join(' · ')}</div>
      ${e.nota?.resumen ? `<div style="margin-top:4px">${escapar(e.nota.resumen)}</div>` : ''}
      ${e.nota?.dudas?.length ? `<div style="margin-top:6px;color:var(--subtitulo)">Dudas:<ul style="margin:3px 0 0;padding-left:17px">${
        e.nota.dudas.map(d => `<li>${escapar(d)}</li>`).join('')}</ul></div>` : ''}
      ${tieneSubs ? `<div class="fila" style="margin-top:9px">
        <input type="number" id="d_${e.version}" value="0" min="0" style="max-width:72px" title="desde (s)">
        <input type="number" id="h_${e.version}" value="66" min="1" style="max-width:72px" title="hasta (s)">
        <button data-render="${e.version}" style="white-space:nowrap">Ver preview</button>
      </div>` : ''}
    </div>`
  }).join('')

  $('#entregas').querySelectorAll('[data-render]').forEach(b => b.onclick = async () => {
    const v = b.dataset.render
    b.disabled = true
    try {
      await api(`/api/proyectos/${slug}/render`, {
        method: 'POST',
        body: JSON.stringify({
          entrega: v,
          desde: Number($(`#d_${v}`).value) || 0,
          hasta: Number($(`#h_${v}`).value) || null
        })
      })
      seguirRender()
    } catch (e) { alert(e.message); b.disabled = false }
  })
}

let planClips = {}      // id -> clip de la entrega visible
let entregaVisible = null
let ultimoEstado = { fase: 'inactivo', hechos: [] }

function entregasConClips () {
  return (D.entregas || []).filter(e => e.plan?.clips?.length)
}

function pintarClips () {
  const conPlan = entregasConClips()
  const panel = $('#panelClips')
  if (!conPlan.length) { panel.style.display = 'none'; return }
  panel.style.display = ''

  // Una entrega a la vez: con varias versiones la lista se volvia interminable.
  if (!conPlan.some(e => e.version === entregaVisible)) entregaVisible = conPlan[conPlan.length - 1].version
  $('#entregaClips').innerHTML = conPlan.map(e =>
    `<option value="${escapar(e.version)}"${e.version === entregaVisible ? ' selected' : ''}>${escapar(e.version)} · ${e.plan.clips.length} clips</option>`).join('')

  const entrega = conPlan.find(e => e.version === entregaVisible)
  planClips = Object.fromEntries(entrega.plan.clips.map(c => [c.id, c]))

  const total = entrega.plan.clips.reduce((s, c) => s + (c.out - c.in), 0)
  $('#resumenClips').textContent =
    `${entrega.plan.clips.length} clips · ${mmss(total)} en total` +
    (entrega.nota?.resumen ? '' : '')

  $('#clips').innerHTML = entrega.plan.clips.map(c => `
    <div class="clip" id="clip_${escapar(entrega.version)}__${escapar(c.id)}" data-id="${escapar(c.id)}">
      <div style="display:flex;align-items:center;gap:8px">
        <b style="flex:1">${escapar(c.titulo || c.id)}</b>
        <span class="estadoClip" data-estado="${escapar(c.id)}">sin renderizar</span>
      </div>
      <div class="meta"><span class="t" data-t="${c.in}">${mmss(c.in)} → ${mmss(c.out)}</span> · ${Math.round(c.out - c.in)}s</div>
      ${c.gancho ? `<div class="gancho">“${escapar(c.gancho)}”</div>` : ''}
      ${c.razon ? `<button class="verMas">por qué este corte</button><div class="razon">${escapar(c.razon)}</div>` : ''}
      <div class="pie">
        <button data-clip="${escapar(c.id)}">Renderizar</button>
        <button data-analizar="${escapar(c.id)}">Analizar salida</button>
        <button data-audio="${escapar(c.id)}" title="Abre este clip arriba para ponerle música y efectos">Música</button>
      </div>
      <div class="soporte"></div>
      <div class="comentar">
        <select data-tipoclip="${escapar(c.id)}">
          <option value="nota" selected>nota</option>
          <option value="corte">corte</option>
          <option value="subtitulo">subtítulo</option>
          <option value="grafico">gráfico</option>
        </select>
        <input data-textoclip="${escapar(c.id)}" placeholder="Comentar este clip…">
        <button data-comentarclip="${escapar(c.id)}">Añadir</button>
      </div>
      <div class="lista" data-comsclip="${escapar(c.id)}"></div>
      <div class="graficos" data-grafs="${escapar(c.id)}"></div>
      <div class="analisis" data-analisis="${escapar(c.id)}" style="display:none"></div>
    </div>`).join('')

  $('#clips').querySelectorAll('.verMas').forEach(b =>
    b.onclick = () => b.closest('.clip').classList.toggle('abierto'))

  $('#clips').querySelectorAll('.t').forEach(el =>
    el.onclick = () => { $('#fuente').value = ''; cambiarFuente(); video.currentTime = Number(el.dataset.t); video.play() })

  $('#clips').querySelectorAll('[data-clip]').forEach(b =>
    b.onclick = () => lanzarClips([b.dataset.clip]))

  $('#clips').querySelectorAll('[data-analizar]').forEach(b =>
    b.onclick = () => analizarSalida(b.dataset.analizar, b))

  $('#clips').querySelectorAll('[data-audio]').forEach(b => b.onclick = () => {
    const fuente = `clip:${entrega.version}__${b.dataset.audio}`
    if (![...$('#fuente').options].some(o => o.value === fuente)) { alert('Renderiza primero este clip: la música va sobre el clip terminado.'); return }
    $('#fuente').value = fuente
    cambiarFuente()
    $('#fuente').scrollIntoView({ behavior: 'smooth' })
  })

  const comentarClip = async (id) => {
    const campo = document.querySelector(`#clips [data-textoclip="${id}"]`)
    const texto = campo.value.trim()
    if (!texto) return
    // Coordenadas del ORIGINAL: inicio del clip + posicion de su reproductor.
    const reproductor = document.querySelector(`[id$="__${id}"] video`)
    const dentro = reproductor ? reproductor.currentTime : 0
    await api(`/api/proyectos/${slug}/comentarios`, {
      method: 'POST',
      body: JSON.stringify({
        t: +(planClips[id].in + dentro).toFixed(2),
        tipo: document.querySelector(`#clips [data-tipoclip="${id}"]`).value,
        clip: id,
        texto
      })
    })
    campo.value = ''
    cargar()
  }
  $('#clips').querySelectorAll('[data-comentarclip]').forEach(b =>
    b.onclick = () => comentarClip(b.dataset.comentarclip))
  $('#clips').querySelectorAll('[data-textoclip]').forEach(i =>
    i.addEventListener('keydown', e => { if (e.key === 'Enter') comentarClip(i.dataset.textoclip) }))

  pintarComentariosDeClips()
  pintarGraficos(entrega)
  aplicarEstadoClips(ultimoEstado)
  seguirClips().catch(() => {})
}

async function lanzarClips (ids) {
  $('#clipsEstado').innerHTML = ''
  try {
    await api(`/api/proyectos/${slug}/clips`, {
      method: 'POST', body: JSON.stringify({ entrega: entregaVisible, ids })
    })
    seguirClips()
  } catch (e) {
    // El error va al panel, no a un alert que se cierra y no deja rastro.
    $('#clipsEstado').innerHTML = `<div style="color:var(--corte)">No se pudo lanzar: ${escapar(e.message)}</div>`
  }
}

$('#entregaClips').onchange = (e) => { entregaVisible = e.target.value; pintarClips(); pintarPista() }
$('#btnTodos').onclick = () => lanzarClips(null)

async function cargarPresets () {
  try {
    const ps = await api('/api/presets')
    const sel = $('#preset')
    sel.innerHTML = '<option value="">— aplicar look —</option>' +
      ps.map(p => `<option value="${escapar(p.nombre)}">${escapar(p.titulo)}</option>`).join('')
  } catch { /* sin presets */ }
}
$('#preset').onchange = async (e) => {
  const nombre = e.target.value
  if (!nombre) return
  e.target.value = ''
  if (!confirm(`¿Aplicar el look "${nombre}" a la entrega ${entregaVisible}?\n\nCambia encuadre y estilo de todos los clips. Los tiempos y los textos no se tocan.`)) return
  try {
    const r = await api(`/api/proyectos/${slug}/presets/aplicar`, {
      method: 'POST', body: JSON.stringify({ entrega: entregaVisible, nombre })
    })
    alert(`Aplicado a ${r.clips} clips.`)
    cargar()
  } catch (err) { alert(err.message) }
}
$('#btnGuardarPreset').onclick = async () => {
  const nombre = prompt('Nombre para este look:', D.meta?.titulo || slug)
  if (!nombre) return
  try {
    await api(`/api/proyectos/${slug}/presets`, {
      method: 'POST', body: JSON.stringify({ entrega: entregaVisible, nombre })
    })
    await cargarPresets()
    alert('Guardado. Ya puedes aplicarlo a otro proyecto.')
  } catch (e) { alert(e.message) }
}

/** Revisa la entrega antes de gastar un render. */
$('#btnRevisar').onclick = async () => {
  const caja = $('#revision')
  const b = $('#btnRevisar'); b.disabled = true
  try {
    const r = await api(`/api/proyectos/${slug}/revisar?entrega=${encodeURIComponent(entregaVisible)}`)
    caja.innerHTML = `<div class="revision">
      <h3>${r.clips} clips · ${r.graficos} gráficos ·
        ${r.errores ? `<span style="color:var(--corte)">${r.errores} errores</span>` : 'sin errores'} ·
        ${r.avisos} avisos</h3>
      ${r.lista.length
        ? r.lista.map(a => `<div class="fila ${a.nivel}">
            <span class="sello">${a.nivel}</span>
            <div><span class="donde">${escapar(a.donde)}</span> — ${escapar(a.texto)}
              <div class="arreglo">${escapar(a.arreglo)}</div></div>
          </div>`).join('')
        : '<div class="meta">Todo en orden.</div>'}
    </div>`
  } catch (e) {
    caja.innerHTML = `<div class="revision" style="color:var(--corte)">${escapar(e.message)}</div>`
  } finally { b.disabled = false }
}

function pintarGraficos (entrega) {
  const todos = entrega.graficos?.graficos || []
  $('#clips').querySelectorAll('[data-grafs]').forEach(caja => {
    const suyos = todos.filter(g => g.clip === caja.dataset.grafs)
    if (!suyos.length) { caja.innerHTML = ''; caja.style.display = 'none'; return }
    caja.style.display = ''
    caja.innerHTML = suyos.map(g => `
      <div class="graf" data-graf="${escapar(g.id)}">
        <div class="cab">
          <b>gráfico</b>
          <span class="meta">${mmss(g.in)} → ${mmss(g.out)} · ${escapar(g.archivo)}</span>
          <button data-prev="${escapar(g.id)}">vista previa</button>
        </div>
        <div class="hueco"></div>
      </div>`).join('')

    caja.querySelectorAll('[data-prev]').forEach(b => b.onclick = async () => {
      const hueco = b.closest('.graf').querySelector('.hueco')
      if (hueco.innerHTML) { hueco.innerHTML = ''; return }
      const clip = planClips[caja.dataset.grafs]
      await montarVivo(hueco, entrega, clip, suyos)
    })
  })
}

/**
 * Previa en vivo de un clip: el video de fondo (el clip renderizado si existe,
 * el original si no) con los graficos y los subtitulos encima como HTML.
 * Iterar aqui no cuesta un render.
 */
async function montarVivo (hueco, entrega, clip, graficos) {
  const fmt = entrega.plan.formato || { ancho: 1080, alto: 1920 }
  const hechos = new Set((ultimoEstado.hechos || []).map(h => h.clave))
  const clave = `${entrega.version}__${clip.id}`
  const renderizado = hechos.has(clave)

  hueco.innerHTML = '<div class="meta">Montando…</div>'
  const src = renderizado
    // &v= con el peso y la fecha del archivo: si no, el navegador sigue mostrando
    // el render anterior aunque el MP4 en disco ya sea otro.
    ? `/api/proyectos/${encodeURIComponent(slug)}/clips/video?archivo=${encodeURIComponent(clave + '.mp4')}&v=${Date.now()}`
    : `/api/proyectos/${encodeURIComponent(slug)}/video`

  hueco.innerHTML = ''
  const esc = montarEscenario(hueco, {
    src,
    ancho: renderizado ? fmt.ancho : (D.meta?.ancho || 1280),
    alto: renderizado ? fmt.alto : (D.meta?.alto || 720)
  })

  // Sobre el clip renderizado el tiempo empieza en 0; sobre el original, en clip.in.
  const aOriginal = (t) => renderizado ? clip.in + t : t
  if (!renderizado) esc.video.currentTime = clip.in

  const pintarGraf = montarGraficos(esc, graficos, g =>
    `/api/proyectos/${encodeURIComponent(slug)}/entregas/${encodeURIComponent(entrega.version)}/graficos/${encodeURIComponent(g.id)}/html`)

  let pintarSubs = () => {}
  if (renderizado) {
    esc.capaSub.style.display = 'none'   // el clip ya los lleva quemados
  } else {
    try {
      const est = entrega.plan.estilo || {}
      const r = await api(`/api/proyectos/${slug}/cues?desde=${clip.in}&hasta=${clip.out}&maxLinea=${est.maxLinea || 26}`)
      pintarSubs = montarSubtitulos(esc, r.cues)
    } catch { /* sin transcripcion */ }
  }

  const tic = () => {
    const t = aOriginal(esc.video.currentTime)
    pintarGraf(t)
    pintarSubs(t)
    if (!esc.video.paused) requestAnimationFrame(tic)
  }
  esc.video.addEventListener('play', tic)
  esc.video.addEventListener('seeked', tic)
  esc.video.addEventListener('loadeddata', tic)

  const nota = document.createElement('div')
  nota.className = 'meta'
  nota.style.marginTop = '6px'
  nota.textContent = renderizado
    ? 'Previa en vivo sobre el clip renderizado. Mueve el gráfico en la timeline y se actualiza sin renderizar.'
    : 'El clip no está renderizado: la previa va sobre el original, sin el encuadre vertical.'
  hueco.appendChild(nota)
}

function pintarComentariosDeClips () {
  const items = D.comentarios?.items || []
  $('#clips').querySelectorAll('[data-comsclip]').forEach(caja => {
    const id = caja.dataset.comsclip
    caja.innerHTML = items.filter(c => c.clip === id).map(c => {
      const dentro = Math.max(0, c.t - (planClips[id]?.in || 0))
      return `<div class="${c.tipo} ${c.estado === 'resuelto' ? 'resuelto' : ''}">
        <span class="quitar" data-borrarcom="${c.id}" title="Borrar">✕</span>
        <b style="color:var(--acento)">${mmss(dentro)}</b> · ${escapar(c.tipo)} — ${escapar(c.texto)}</div>`
    }).join('')
  })
  $('#clips').querySelectorAll('[data-borrarcom]').forEach(x => x.onclick = async () => {
    await api(`/api/proyectos/${slug}/comentarios/${x.dataset.borrarcom}`, { method: 'DELETE' })
    cargar()
  })
}

/** Pinta el estado de la cola sobre las tarjetas ya dibujadas. */
function aplicarEstadoClips (r) {
  const caja = $('#clipsEstado')
  const enCurso = r.fase === 'renderizando'

  if (enCurso) {
    // El avance combina el clip actual con lo que lleva de el.
    const dentro = (r.pc || 0) / 100
    const total = ((r.i + dentro) / r.total) * 100
    caja.innerHTML = `<div>Renderizando <b>${escapar(r.actual || '')}</b> de ${escapar(r.entrega || '')}
      (${r.i + 1} de ${r.total}) · ${escapar(r.paso || '')} ${r.pc || 0}%</div>
      <div class="barra"><i style="width:${total.toFixed(1)}%"></i></div>`
  } else if (r.fase === 'error') {
    caja.innerHTML = `<div style="color:var(--corte)">Falló en ${escapar(r.actual || '')}: ${escapar(r.error || '')}</div>`
  } else caja.innerHTML = ''

  $('#clips').querySelectorAll('[data-clip]').forEach(b => { b.disabled = enCurso })
  $('#btnTodos').disabled = enCurso

  // Aceptamos tambien la forma antigua (sin "clave") por si el server no se
  // reinicio tras actualizar: sin esto el clip se renderiza y no aparece nunca.
  const hechos = new Map()
  for (const h of r.hechos || []) hechos.set(h.clave || h.id, h)
  $('#clips').querySelectorAll('.clip').forEach(tarjeta => {
    const id = tarjeta.dataset.id
    const etiqueta = tarjeta.querySelector('[data-estado]')
    const hecho = hechos.get(`${entregaVisible}__${id}`) || hechos.get(id)

    if (enCurso && r.actual === id && r.entrega === entregaVisible) {
      etiqueta.textContent = `${r.pc || 0}%`; etiqueta.className = 'estadoClip curso'
    } else if (r.fase === 'error' && r.actual === id) {
      etiqueta.textContent = 'falló'; etiqueta.className = 'estadoClip fallo'
    } else if (hecho) {
      etiqueta.textContent = `${(hecho.bytes / 1048576).toFixed(1)} MB`
      etiqueta.className = 'estadoClip listo'
    } else {
      etiqueta.textContent = 'sin renderizar'; etiqueta.className = 'estadoClip'
    }

    const soporte = tarjeta.querySelector('.soporte')
    const url = hecho
      ? `/api/proyectos/${encodeURIComponent(slug)}/clips/video?archivo=${encodeURIComponent(hecho.archivo)}&v=${hecho.bytes}`
      : null
    const actual = soporte.querySelector('video')
    if (!url) { soporte.innerHTML = ''; return }
    if (actual && actual.dataset.url === url) return
    soporte.innerHTML = ''
    const v = document.createElement('video')
    v.className = 'vertical'; v.controls = true; v.preload = 'none'
    v.src = url; v.dataset.url = url
    soporte.appendChild(v)
  })
}

/** Mira la propia salida con la misma vara que la referencia. */
async function analizarSalida (id, boton) {
  const caja = document.querySelector(`[data-analisis="${id}"]`)
  if (caja.style.display !== 'none' && caja.innerHTML) {
    caja.style.display = 'none'; caja.innerHTML = ''; return
  }
  caja.style.display = ''
  caja.innerHTML = '<div class="meta">Analizando…</div>'
  boton.disabled = true
  try {
    let r = await api(`/api/proyectos/${slug}/clips/analisis?entrega=${encodeURIComponent(entregaVisible)}&id=${encodeURIComponent(id)}`)
    if (!r.medidas) {
      await api(`/api/proyectos/${slug}/clips/analisis`, {
        method: 'POST', body: JSON.stringify({ entrega: entregaVisible, id })
      })
      r = await api(`/api/proyectos/${slug}/clips/analisis?entrega=${encodeURIComponent(entregaVisible)}&id=${encodeURIComponent(id)}`)
    }
    await pintarAnalisis(caja, id, r.medidas)
  } catch (e) {
    caja.innerHTML = `<div class="meta" style="color:var(--corte)">${escapar(e.message)}</div>`
  } finally { boton.disabled = false }
}

async function pintarAnalisis (caja, id, med) {
  if (!med) { caja.innerHTML = '<div class="meta">Sin medidas.</div>'; return }
  const clave = `${entregaVisible}__${id}`
  const hojas = (med.imagenes?.hojas || []).map(f =>
    `<img src="/api/proyectos/${encodeURIComponent(slug)}/clips/analisis/${encodeURIComponent(clave)}/hoja/${encodeURIComponent(f)}">`).join('')

  let tabla = ''
  const ref = $('#refEstilo').value
  if (ref) {
    try {
      const c = await api(`/api/comparar?referencia=${encodeURIComponent(ref)}&slug=${encodeURIComponent(slug)}&entrega=${encodeURIComponent(entregaVisible)}&id=${encodeURIComponent(id)}`)
      tabla = `<table class="tablaComp">
        <tr><th>medida</th><th>referencia</th><th>salida</th><th>dif</th></tr>
        ${c.filas.map(f => `<tr class="${f.estado === 'corregir' ? 'corregir' : f.estado === 'ok' ? 'ok' : 'sindato'}">
          <td>${escapar(f.etiqueta)}</td><td>${f.referencia ?? '—'}</td><td>${f.salida ?? '—'}</td>
          <td>${f.diferencia == null ? '—' : (f.diferencia > 0 ? '+' : '') + f.diferencia}</td></tr>`).join('')}
        ${c.colores.map(x => `<tr><td>${escapar(x.etiqueta)}</td>
          <td colspan="1">${muestra(x.referencia)}</td><td colspan="2">${muestra(x.salida)}</td></tr>`).join('')}
      </table>
      <div class="meta" style="margin-top:6px">${c.porCorregir} medidas fuera de tolerancia · ${escapar(c.aOjo)}</div>`
    } catch (e) {
      tabla = `<div class="meta" style="color:var(--subtitulo)">${escapar(e.message)}</div>`
    }
  } else {
    tabla = '<div class="meta">Elige una referencia arriba para comparar con números.</div>'
  }

  const s = med.subtitulos
  caja.innerHTML = `
    <div class="meta">plano medio ${med.ritmo?.planoMedio}s · ${med.habla?.palabrasPorMinuto} ppm ·
      ${med.audio?.lufs ?? '—'} LUFS${s?.detectado ? ` · subtítulo al ${s.desdeAbajo}% desde abajo` : ' · sin subtítulo detectado'}</div>
    ${tabla}
    <div class="meta" style="margin-top:10px">Hoja de contactos de este clip, mismo formato que la de la referencia:</div>
    ${hojas}`
}

const muestra = (hex) => hex
  ? `<span style="display:inline-block;width:11px;height:11px;border-radius:3px;background:${escapar(hex)};vertical-align:-1px;margin-right:5px;border:1px solid var(--linea)"></span>${escapar(hex)}`
  : '—'

async function cargarReferencias () {
  try {
    const rs = await api('/api/referencias')
    const sel = $('#refEstilo')
    const previa = sel.value
    sel.innerHTML = '<option value="">— ninguna —</option>' +
      rs.filter(r => r.fase === 'listo').map(r =>
        `<option value="${escapar(r.slug)}">${escapar(r.titulo)}</option>`).join('')
    if ([...sel.options].some(o => o.value === previa)) sel.value = previa
  } catch { /* sin referencias */ }
}
$('#refEstilo').onchange = () => {
  // Repintar los analisis abiertos con la nueva referencia.
  document.querySelectorAll('[data-analisis]').forEach(async caja => {
    if (caja.style.display === 'none' || !caja.innerHTML) return
    const id = caja.dataset.analisis
    const r = await api(`/api/proyectos/${slug}/clips/analisis?entrega=${encodeURIComponent(entregaVisible)}&id=${encodeURIComponent(id)}`)
    pintarAnalisis(caja, id, r.medidas)
  })
}

let temporizadorClips = null
async function seguirClips () {
  clearTimeout(temporizadorClips)
  ultimoEstado = await api(`/api/proyectos/${slug}/clips/estado`)
  aplicarEstadoClips(ultimoEstado)
  pintarFuentes(ultimasPreviews)
  if (ultimoEstado.fase === 'renderizando') temporizadorClips = setTimeout(seguirClips, 1200)
}

let temporizadorRender = null
async function seguirRender () {
  clearTimeout(temporizadorRender)
  const r = await api(`/api/proyectos/${slug}/render/estado`)
  const caja = $('#renderEstado')

  if (r.fase === 'renderizando') {
    caja.innerHTML = `<div>Renderizando ${escapar(r.archivo || '')}…</div>
      <div class="barra"><i style="width:${r.progreso || 0}%"></i></div>`
    temporizadorRender = setTimeout(seguirRender, 900)
  } else if (r.fase === 'error') {
    caja.innerHTML = `<div style="color:var(--corte)">Falló el render: ${escapar(r.error || '')}</div>`
  } else if (r.fase === 'listo') {
    caja.innerHTML = `<div style="color:var(--ok)">Listo: ${escapar(r.archivo)}</div>`
  } else caja.innerHTML = ''

  pintarFuentes(r.renders || [], r.fase === 'listo' ? r.archivo : null)
  $('#entregas').querySelectorAll('[data-render]').forEach(b => { b.disabled = r.fase === 'renderizando' })
}

let cortesHechos = []
let ultimasPreviews = []
let mezclasHechas = []
const clipsHechos = () => (ultimoEstado.hechos || []).filter(h => h.entrega && h.clave)

const audio = montarAudio({
  slug,
  video,
  // Al terminar se muestra el resultado, salvo que ya se este viendo otra cosa.
  alTerminar: async (hecho) => {
    await cargarMezclas()
    pintarFuentes(ultimasPreviews, `audio:${hecho.archivo}`)
  },
})
async function cargarMezclas () {
  mezclasHechas = await api(`/api/proyectos/${slug}/audio/mezclas`)
  pintarFuentes(ultimasPreviews)
}

function pintarFuentes (renders, autoseleccionar) {
  ultimasPreviews = renders
  const sel = $('#fuente')
  const actual = sel.value
  sel.innerHTML = '<option value="">Video original</option>' +
    (pitHecho ? '<option value="pitidos">con pitidos</option>' : '') +
    clipsHechos().map(h => `<option value="clip:${escapar(h.clave)}">clip · ${escapar(h.entrega)} ${escapar(h.id)}</option>`).join('') +
    mezclasHechas.map(m => `<option value="audio:${escapar(m.archivo)}">con audio · ${escapar(m.archivo)}</option>`).join('') +
    cortesHechos.map(c => `<option value="cortes:${escapar(c.entrega)}">cortado · ${escapar(c.entrega)} (${(c.bytes / 1048576).toFixed(1)} MB)</option>`).join('') +
    renders.map(r => `<option value="${escapar(r.archivo)}">preview · ${escapar(r.archivo)} (${(r.bytes / 1048576).toFixed(1)} MB)</option>`).join('')
  const elegido = autoseleccionar && autoseleccionar !== actual ? autoseleccionar : actual
  if ([...sel.options].some(o => o.value === elegido)) sel.value = elegido
  cambiarFuente()
}

function cambiarFuente () {
  const archivo = $('#fuente').value
  const nueva = !archivo
    ? `/api/proyectos/${encodeURIComponent(slug)}/video`
    : archivo === 'pitidos'
      ? `/api/proyectos/${encodeURIComponent(slug)}/pitidos/video?v=${encodeURIComponent(pitHecho?.creado || '')}`
    : archivo.startsWith('clip:')
      ? `/api/proyectos/${encodeURIComponent(slug)}/clips/video?archivo=${encodeURIComponent(archivo.slice(5) + '.mp4')}&v=${clipsHechos().find(h => h.clave === archivo.slice(5))?.bytes || ''}`
    : archivo.startsWith('audio:')
      ? `/api/proyectos/${encodeURIComponent(slug)}/audio/video?archivo=${encodeURIComponent(archivo.slice(6))}&v=${encodeURIComponent(mezclasHechas.find(m => m.archivo === archivo.slice(6))?.creado || '')}`
    : archivo.startsWith('cortes:')
      ? `/api/proyectos/${encodeURIComponent(slug)}/cortes/video?archivo=${encodeURIComponent(archivo.slice(7) + '.mp4')}`
      : `/api/proyectos/${encodeURIComponent(slug)}/render/video?archivo=${encodeURIComponent(archivo)}`
  if (video.dataset.fuente === nueva) return
  // Entre original y pitidos se conserva el punto donde estabas.
  const t = /\/(pitidos\/)?video(\?v=|$)/.test(video.dataset.fuente || '') && mismosTiempos() ? video.currentTime : 0
  if (t) video.addEventListener('loadedmetadata', () => { video.currentTime = t }, { once: true })
  video.dataset.fuente = nueva
  video.src = nueva
  audio.ver(archivo, $('#fuente').selectedOptions[0]?.textContent || 'Video original')
  $('#notaFuente').textContent = !archivo ? ''
    : archivo === 'pitidos' ? 'Mismos tiempos que el original.'
    : archivo.startsWith('clip:') ? 'Clip terminado: la timeline de arriba sigue siendo la del original.'
    : archivo.startsWith('audio:') ? 'Resultado con música y efectos.'
    : archivo.startsWith('cortes:')
      ? 'Versión cortada: la timeline de arriba sigue siendo la del original.'
      : 'La preview empieza en 0:00 aunque cubra otro tramo del original.'
}
$('#fuente').onchange = cambiarFuente

// --- interaccion ---
video.addEventListener('timeupdate', () => {
  if (!mismosTiempos()) { $('#rActual').textContent = $('#tActual').textContent = mmss(video.currentTime); return }
  tl?.marcarTiempo(video.currentTime)
  $('#rActual').textContent = $('#tActual').textContent = mmss(video.currentTime)
  const t = video.currentTime
  $('#tr').querySelectorAll('p').forEach(p =>
    p.classList.toggle('activo', t >= Number(p.dataset.in) && t < Number(p.dataset.out)))
})
video.addEventListener('loadedmetadata', () => {
  if (!duracion) { duracion = video.duration; $('#rTotal').textContent = mmss(duracion); pintarPista() }
})

async function agregar () {
  const texto = $('#texto').value.trim()
  if (!texto) return
  // Sobre un clip, el segundo del reproductor se lleva al del original.
  const [, version, id] = /^clip:(.+?)__(.+)$/.exec($('#fuente').value) || []
  const clip = id && D.entregas.find(e => e.version === version)?.plan?.clips?.find(c => c.id === id)
  await api(`/api/proyectos/${slug}/comentarios`, {
    method: 'POST',
    body: JSON.stringify({ t: +((clip?.in || 0) + video.currentTime).toFixed(2), tipo: $('#tipo').value, texto, ...(clip ? { clip: id } : {}) })
  })
  $('#texto').value = ''
  cargar()
}
$('#btnCom').onclick = agregar
$('#texto').addEventListener('keydown', e => { if (e.key === 'Enter') agregar() })

$('#btnRevision').onclick = async () => {
  const b = $('#btnRevision'); b.disabled = true; b.textContent = 'Subiendo…'
  try {
    const r = await api(`/api/proyectos/${slug}/pedir-revision`, { method: 'POST' })
    alert(r.sinCambios ? 'No había cambios nuevos que subir.' : `Subido. Commit ${r.commit}`)
  } catch (e) { alert(e.message) } finally { b.disabled = false; b.textContent = 'Pedir revisión' }
}

document.addEventListener('keydown', e => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
  if (e.key === ' ') { e.preventDefault(); video.paused ? video.play() : video.pause() }
  if (e.key === 'ArrowLeft') video.currentTime -= 2
  if (e.key === 'ArrowRight') video.currentTime += 2
  if (e.key.toLowerCase() === 'c') { e.preventDefault(); video.pause(); $('#texto').focus() }
})

cargarReferencias()
cargarPresets()
cargar()
cargarMezclas().catch(() => {})
