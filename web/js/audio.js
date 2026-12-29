// Panel "Musica y efectos": una timeline aparte, en segundos de la pieza que se
// esta viendo (el original, un clip o una version cortada). Se oye en vivo junto
// al video con la misma formula de volumen que usa el render (mezcla.js).
import { api, mmss, escapar } from './comun.js'
import { crearTimeline } from './timeline.js'
import { ganancia, posicion } from './mezcla.js'

const $ = (s) => document.querySelector(s)
const COLOR = { musica: '#3ecf8e', efectos: '#f5c445' }
const r2 = n => +Number(n).toFixed(2)

/** Fuente del reproductor -> pieza sobre la que se pone audio (null: no aplica). */
export const baseDe = (fuente) => !fuente || fuente === 'pitidos' ? 'original'
  : /^(clip|cortes):/.test(fuente) ? fuente : null

export function montarAudio ({ slug, video, alTerminar }) {
  const raiz = `/api/proyectos/${encodeURIComponent(slug)}/audio`
  let base = null
  let E = null            // lo ultimo que dijo el servidor
  let elegido = null
  let temporizador = null
  let turno = 0
  let guardando = Promise.resolve()
  const sonando = new Map()   // id -> <audio>
  const url = (ruta = '') => `${raiz}${ruta}?base=${encodeURIComponent(base)}`
  const largoDe = (archivo) => E?.sonidos.find(s => s.archivo === archivo)?.duracion || 0
  const actual = () => E?.mezcla.items.find(x => x.id === elegido)

  const tl = crearTimeline($('#tlAudio'), {
    imanCabezal: true,
    textoIman: 'imantar al cabezal, cortes y gráficos',
    alBuscar: (t) => { video.currentTime = t }
  })

  // --- previa en vivo ---
  let contexto = null, nodoVideo = null
  function volumenDelVideo () {
    const v = base && E ? E.mezcla.volumenVideo : 1
    if (!nodoVideo && v === 1) return      // sin tocar el audio del video si no hace falta
    if (!nodoVideo) {
      contexto = new AudioContext()
      nodoVideo = contexto.createGain()
      contexto.createMediaElementSource(video).connect(nodoVideo).connect(contexto.destination)
    }
    if (contexto.state === 'suspended') contexto.resume()
    nodoVideo.gain.value = v
  }

  function callar () { for (const a of sonando.values()) a.pause() }

  function sincronizar () {
    if (!base || !E || video.paused || video.seeking || video.readyState < 3) return callar()
    const t = video.currentTime
    for (const x of E.mezcla.items) {
      let a = sonando.get(x.id)
      if (a && a.dataset.archivo !== x.archivo) { a.pause(); a = null }
      if (!a) {
        a = new Audio(`${raiz}/sonidos/${encodeURIComponent(x.archivo)}`)
        a.preload = 'auto'; a.dataset.archivo = x.archivo
        sonando.set(x.id, a)
      }
      if (t < x.in || t >= x.out) { a.pause(); continue }
      a.loop = !!x.repetir
      a.playbackRate = video.playbackRate
      a.volume = video.muted ? 0 : Math.min(1, ganancia(x, E.voz, t) * video.volume)
      const debe = posicion(x, t, a.duration || largoDe(x.archivo))
      // Corregir a cada rato se oiria a saltos: como mucho una vez por segundo.
      const desfase = Math.abs(a.currentTime - debe)
      const hace = performance.now() - (a.ajustado || 0)
      if (a.paused || desfase > 0.4 || (desfase > 0.06 && hace > 1000)) {
        if (!a.seeking && desfase > 0.02) { a.currentTime = debe; a.ajustado = performance.now() }
      }
      if (a.paused) a.play().catch(() => {})
    }
    for (const [id, a] of sonando) if (!E.mezcla.items.some(x => x.id === id)) { a.pause(); sonando.delete(id) }
  }
  function bucle () {
    if (video.paused) return callar()
    sincronizar()
    if (base) tl.marcarTiempo(video.currentTime)
    requestAnimationFrame(bucle)
  }
  video.addEventListener('play', () => { volumenDelVideo(); bucle() })
  video.addEventListener('pause', callar)
  video.addEventListener('emptied', callar)
  for (const ev of ['timeupdate', 'seeked']) {
    video.addEventListener(ev, () => { if (base) tl.marcarTiempo(video.currentTime); sincronizar() })
  }

  // --- dibujo ---
  const estiloOnda = (it) => {
    const largo = largoDe(it.archivo)
    if (!largo) return ''
    const ventana = it.out - it.in
    const ancho = largo / ventana * 100
    const x = largo > ventana ? it.desde / (largo - ventana) * 100 : 0
    return `background-image:url('${raiz}/ondas/${encodeURIComponent(it.archivo)}');` +
      `background-size:${ancho}% 100%;background-position-x:${Math.abs(largo - ventana) < 0.01 ? 0 : x}%;background-repeat:${it.repetir ? 'repeat-x' : 'no-repeat'};`
  }

  // Un bloque sin "repetir" no puede durar mas que lo que queda del sonido.
  function alLimitar (it, borde, previo) {
    it.desdePrevio ??= it.desde
    const largo = largoDe(it.archivo)
    if (borde === 'in') {
      if (!it.repetir) it.in = Math.max(it.in, previo.in - it.desdePrevio)
      const d = it.desdePrevio + it.in - previo.in
      it.desde = it.repetir && largo ? ((d % largo) + largo) % largo : Math.max(0, d)
    } else if (!it.repetir && largo) it.out = Math.min(it.out, it.in + largo - it.desde)
  }

  function pintarTimeline () {
    const pista = (clave, etiqueta) => ({
      etiqueta,
      movible: true,
      minimo: 0.1,
      items: E.mezcla.items.filter(x => x.pista === clave).map(x => ({
        ...x, titulo: escapar(x.archivo.replace(/\.\w+$/, '')), color: COLOR[clave], elegido: x.id === elegido, estilo: estiloOnda
      })),
      alElegir: (it) => { elegido = it.id; pintarTimeline(); pintarElegido() },
      alLimitar,
      alEditar: (it) => {
        elegido = it.id
        cambiar(it.id, { in: it.in, out: it.out, desde: it.desde })
      }
    })
    const cambioDuracion = tl.estado.duracion !== E.duracion
    tl.configurar({
      duracion: E.duracion,
      ...(cambioDuracion ? { desde: 0, hasta: E.duracion } : {}),
      onda: base === 'original' && E.tieneAudio ? `/api/proyectos/${encodeURIComponent(slug)}/onda.png` : null,
      palabras: E.imanes.map(t => ({ in: t, out: t })),
      fondos: { silencios: [], huecos: [], voz: E.voz },
      pistas: [pista('musica', 'música'), pista('efectos', 'efectos')]
    })
    if (!tl.estado.onda) $('#tlAudio .tl-onda').style.backgroundImage = 'none'
    tl.marcarTiempo(video.currentTime)
  }

  function pintarElegido () {
    const x = actual()
    const caja = $('#audElegido')
    if (!x) {
      caja.innerHTML = E.mezcla.items.length ? '<div class="meta">Haz clic en un bloque para ajustar su volumen y sus fundidos.</div>' : ''
      return
    }
    const deslizador = (k, texto, max, paso, valor, unidad) => `<label class="meta">${texto} <b data-ver="${k}">${unidad(valor)}</b>
      <input type="range" data-k="${k}" min="0" max="${max}" step="${paso}" value="${valor}"></label>`
    const tope = Math.min(10, r2(x.out - x.in))
    const pc = v => `${Math.round(v * 100)}%`
    const seg = v => `${r2(v)} s`
    caja.innerHTML = `
      <div class="fila" style="align-items:center"><b style="flex:1;word-break:break-all">${escapar(x.archivo)}</b>
        <span class="meta">${r2(x.in)} s → ${r2(x.out)} s</span>
        <button data-quitar>Quitar</button></div>
      <div class="audControles">
        ${deslizador('volumen', 'volumen', 1, 0.01, x.volumen, pc)}
        ${deslizador('entrada', 'fundido de entrada', tope, 0.1, x.entrada, seg)}
        ${deslizador('salida', 'fundido de salida', tope, 0.1, x.salida, seg)}
        ${x.bajarConVoz ? deslizador('atenuacion', 'con voz queda al', 1, 0.05, x.atenuacion, pc) : ''}
      </div>
      <div class="fila audOpciones">
        <label class="meta"><input type="checkbox" data-c="bajarConVoz" ${x.bajarConVoz ? 'checked' : ''} ${E.voz.length || x.bajarConVoz ? '' : 'disabled'}>
          bajar cuando alguien habla${E.voz.length ? '' : ' (no hay voz detectada)'}</label>
        <label class="meta"><input type="checkbox" data-c="repetir" ${x.repetir ? 'checked' : ''}> repetir en bucle</label>
        <label class="meta">pista <select data-pista><option value="musica">música</option><option value="efectos"${x.pista === 'efectos' ? ' selected' : ''}>efectos</option></select></label>
      </div>
      ${x.nota ? `<div class="meta">${escapar(x.nota)}</div>` : ''}`
    caja.querySelectorAll('[data-k]').forEach(n => {
      n.oninput = () => {      // se oye mientras se mueve; se guarda al soltar
        x[n.dataset.k] = Number(n.value)
        caja.querySelector(`[data-ver="${n.dataset.k}"]`).textContent = (/entrada|salida/.test(n.dataset.k) ? seg : pc)(Number(n.value))
      }
      n.onchange = () => cambiar(x.id, { [n.dataset.k]: Number(n.value) })
    })
    caja.querySelectorAll('[data-c]').forEach(n => { n.onchange = () => cambiar(x.id, { [n.dataset.c]: n.checked }) })
    caja.querySelector('[data-pista]').onchange = (e) => cambiar(x.id, { pista: e.target.value })
    caja.querySelector('[data-quitar]').onclick = () => {
      E.mezcla.items = E.mezcla.items.filter(y => y.id !== x.id)
      elegido = null
      guardar()
    }
  }

  function pintarEstado () {
    const hay = E.mezcla.items.length
    $('#btnAudRender').disabled = !hay || E.fase === 'renderizando' || !E.pendiente
    $('#audEstado').innerHTML = E.fase === 'renderizando' ? 'Renderizando con audio…'
      : E.fase === 'error' ? `<span style="color:var(--corte)">Falló: ${escapar(E.error || '')}</span>`
        : !hay ? 'Agrega un audio: se coloca en el segundo donde está el video.'
          : E.pendiente ? 'Dale play para escucharlo. Lo colocado se guarda solo; falta renderizar.'
            : `<span style="color:var(--ok)">Listo:</span> <code style="word-break:break-all">renders/${escapar(slug)}/audio/${escapar(E.hecho.archivo)}</code>`
    $('#btnAudRender').textContent = E.fase === 'error' ? 'Reintentar render' : 'Renderizar con audio'
    if (E.fase === 'error' && hay) $('#btnAudRender').disabled = false
  }

  function pintar () {
    const sel = $('#audSonidos')
    sel.innerHTML = '<option value="">usar uno ya subido…</option>' +
      E.sonidos.map(s => `<option value="${escapar(s.archivo)}">${escapar(s.archivo)} (${mmss(s.duracion)})</option>`).join('')
    sel.style.display = E.sonidos.length ? '' : 'none'
    $('#audVideo').disabled = !E.tieneAudio
    $('#audVideo').value = E.mezcla.volumenVideo
    $('#audVideoVer').textContent = E.tieneAudio ? `${Math.round(E.mezcla.volumenVideo * 100)}%` : 'el video no tiene sonido'
    pintarTimeline(); pintarElegido(); pintarEstado()
  }

  // --- datos ---
  function cambiar (id, parcial) {
    const x = E.mezcla.items.find(y => y.id === id)
    if (!x) return
    Object.assign(x, parcial)
    guardar()
  }

  // Un guardado detras de otro: cada uno necesita la version que dejo el anterior.
  function guardar () {
    const miBase = base, miTurno = turno
    guardando = guardando.then(async () => {
      if (miBase !== base || miTurno !== turno) return
      try {
        const enviado = JSON.stringify(E.mezcla)
        const r = await api(url(), { method: 'PUT', body: JSON.stringify({ mezcla: E.mezcla, version: E.version }) })
        if (miTurno !== turno) return
        // Si se siguio editando mientras guardaba, no se pisa lo nuevo.
        if (JSON.stringify(E.mezcla) !== enviado) r.mezcla = E.mezcla
        E = r
        pintar()
      } catch (e) { alert(e.message); if (miTurno === turno) await cargar() }
    })
    return guardando
  }

  async function cargar () {
    const mio = ++turno
    clearTimeout(temporizador)
    try {
      const r = await api(url())
      if (mio !== turno) return
      E = r
      $('#audAviso').textContent = ''
      $('#audCuerpo').style.display = ''
      pintar(); volumenDelVideo(); seguir()
    } catch (e) {
      if (mio !== turno) return
      E = null
      $('#audAviso').textContent = e.message
      $('#audCuerpo').style.display = 'none'
    }
  }

  async function seguir () {
    clearTimeout(temporizador)
    if (E?.fase !== 'renderizando') return
    const mio = turno
    temporizador = setTimeout(async () => {
      try {
        const r = await api(url())
        if (mio !== turno) return
        const { fase, error, hecho, pendiente } = r
        Object.assign(E, { fase, error, hecho, pendiente })
        pintarEstado()
        if (fase === 'listo') alTerminar?.(hecho)
      } catch { /* se reintenta */ }
      if (mio === turno) seguir()
    }, 900)
  }

  async function colocar (archivo) {
    const largo = largoDe(archivo)
    const efecto = largo < 6
    let t = r2(Math.min(video.currentTime, E.duracion - 0.2))
    // La musica al final del video no serviria de nada: arranca desde el principio.
    if (!efecto && E.duracion - t < 1) t = 0
    const usados = new Set(E.mezcla.items.map(x => x.id))
    let n = 1
    while (usados.has(`a${n}`)) n++
    elegido = `a${n}`
    const fin = Math.min(E.duracion, t + largo)
    E.mezcla.items.push({
      id: elegido, archivo, pista: efecto ? 'efectos' : 'musica', in: t, out: fin, desde: 0,
      volumen: efecto ? 0.8 : 0.5, entrada: 0, salida: efecto ? 0 : Math.min(1.5, (fin - t) / 2),
      bajarConVoz: !efecto && E.voz.length > 0, atenuacion: 0.25, repetir: false
    })
    await guardar()
  }

  async function subir (archivos) {
    const b = $('#btnAudAnadir')
    const miTurno = turno
    b.disabled = true; b.textContent = 'Subiendo…'
    try {
      for (const f of archivos) {
        const r = await fetch(`${raiz}/sonidos?nombre=${encodeURIComponent(f.name)}`, {
          method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' }
        })
        const d = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`)
        if (miTurno !== turno) return
        E.sonidos.push(d)
        await colocar(d.archivo)
      }
    } catch (e) { alert(e.message) } finally { b.disabled = false; b.textContent = '+ Audio'; $('#audArchivo').value = '' }
  }

  $('#btnAudAnadir').onclick = () => $('#audArchivo').click()
  $('#audArchivo').onchange = (e) => subir([...e.target.files])
  $('#audSonidos').onchange = (e) => { const f = e.target.value; e.target.value = ''; if (f) colocar(f) }
  const panel = $('#panelAudio')
  panel.addEventListener('dragover', e => e.preventDefault())
  panel.addEventListener('drop', e => { e.preventDefault(); if (E && e.dataTransfer.files.length) subir([...e.dataTransfer.files]) })
  $('#audVideo').oninput = (e) => {
    E.mezcla.volumenVideo = Number(e.target.value)
    $('#audVideoVer').textContent = `${Math.round(e.target.value * 100)}%`
    volumenDelVideo()
  }
  $('#audVideo').onchange = () => guardar()
  $('#btnAudRender').onclick = async () => {
    await guardando
    const mio = turno
    try {
      const r = await api(url('/render'), { method: 'POST' })
      if (mio !== turno) return
      E.fase = r.fase; E.pendiente = r.pendiente
      pintarEstado(); seguir()
    } catch (e) { alert(e.message) }
  }

  return {
    /** Llamar cada vez que cambia lo que se ve en el reproductor. */
    ver (fuente, nombre) {
      const nueva = baseDe(fuente)
      callar()
      $('#audDonde').textContent = nueva ? `sobre: ${nombre}` : ''
      base = nueva; E = null; elegido = null
      if (!base) {
        turno++; clearTimeout(temporizador)
        volumenDelVideo()
        $('#audCuerpo').style.display = 'none'
        $('#audAviso').textContent = 'Para poner o mover audio, elige arriba el video original, un clip o una versión cortada.'
        return
      }
      guardando.then(cargar)     // la version que se lee debe incluir lo ultimo guardado
    }
  }
}
