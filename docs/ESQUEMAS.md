# Esquemas de datos

Regla de oro: **todos los tiempos van en segundos y en coordenadas del video ORIGINAL**,
nunca del render. Si se cortan silencios, los tiempos no se reescriben: se traducen al
render usando la tabla `conservar` de `cortes.json`. Sin esta regla, subtítulos y
comentarios se desincronizan en cuanto hay una segunda versión.

## meta.json
```json
{
  "slug": "2026-09-explainer-01",
  "titulo": "Explainer 01",
  "videoPath": "C:\\videos\\explainer-01.mp4",
  "creado": "2026-09-02T18:00:00.000Z",
  "duracion": 302.4, "bytes": 418000000,
  "ancho": 1080, "alto": 1920, "fps": 30, "tieneAudio": true
}
```
`videoPath` es local: solo sirve en el PC que generó el proyecto.

## transcript.json
```json
{ "idioma": "es", "modelo": "medium", "device": "cuda", "duracion": 302.4,
  "segmentos": [
    { "id": 0, "in": 0.42, "out": 4.10, "texto": "Hoy te voy a contar…",
      "palabras": [ { "p": "Hoy", "in": 0.42, "out": 0.61 } ] } ] }
```

`motor` dice con qué se transcribió (`faster` si falta). Con `timestamped` viene además
`"rellenos": [ { "in": 6.1, "out": 6.5 } ]`: las muletillas que el modelo marcó como `[*]`;
no entran en `palabras`, así los subtítulos no las muestran.

### Motores (`TRANSCRIPTOR`)

| motor | qué aporta | licencia |
|---|---|---|
| `faster` | rápido; el de siempre | MIT |
| `whisperx` | realinea cada palabra contra el audio (wav2vec2 en español). Los números ("10") no se alinean: se interpolan entre las vecinas | BSD-2 |
| `timestamped` | `detect_disfluencies`: marca muletillas | AGPL-3.0 |

CrisperWhisper se descartó: sus modelos son solo para uso no comercial.
`npm run comparar -- <slug> [motores]` los prueba sin tocar el transcript del proyecto.

## huecos.json

Tramos con voz (fuera de `silencios.json`) donde no hay ninguna palabra transcrita, de 0.2 s
o más. Casi siempre es un "ehh", una respiración fuerte o una palabra que Whisper ubicó tarde
(si el hueco cae justo antes de una palabra clave, sospecha lo segundo).
Se recalcula al terminar el ingest y al recalcular silencios; para proyectos viejos se calcula
al vuelo. Lo escribe `server/huecos.js`, sin modelos.
```json
{ "motor": "whisperx", "min": 0.2,
  "tramos": [ { "in": 11.77, "out": 12.45, "dur": 0.68, "tipo": "hueco",
                "antes": "facturación", "despues": "digitalizando" } ] }
```
`tipo` es `hueco` o `relleno` (muletilla marcada por `timestamped`).

## hablantes.json

Quién habla en cada momento, para videos de **pantalla partida** (videollamada o entrevista a dos
cámaras). Lo escribe `scripts/hablantes.py` con el botón **Detectar quién habla**.

Cómo funciona: en el recuadro de cada persona, el Face Landmarker de MediaPipe da por fotograma
(10 por segundo) cuánto tiene abierta la mandíbula (`jawOpen`). Lo que delata al que habla no es
tener la boca abierta sino que se **abra y cierre**, así que la señal es la media de |Δ jawOpen| en
una ventana de 0.5 s. Cada palabra de la transcripción va a la persona con más señal mientras se
dice (±0.12 s); una palabra suelta en medio de otro hablante y con poca diferencia se considera
ruido. Sin modelos de voz, sin cuentas y sin GPU: unos 7 min para una entrevista de 35 min.

Los recuadros son los `fuente.personas` de la entrega más reciente que los tenga (los mismos
de los clips apilados), o los que se pasen en `POST /api/proyectos/:slug/hablantes`
con `{ "personas": [...] }`.

```json
{ "motor": "mediapipe-jawOpen", "fps": 10,
  "personas": [ { "nombre": "Fernando Velarde", "x": 1074, "y": 296, "ancho": 650, "alto": 470 } ],
  "sinCara": [0.02, 0.0],
  "tramos": [ { "in": 624.36, "out": 649.8, "persona": 1, "nombre": "Rodolfo Braganini",
                "palabras": 61, "conf": 0.87 } ],
  "segmentos": [ { "id": 107, "persona": 1, "parte": 0.96, "mixto": false } ],
  "palabras": [ { "in": 624.36, "quien": 1, "conf": 0.91 } ],
  "senal": { "fps": 5, "valores": [[0.01, 0.0], [0.08, 0.11]] } }
```

- `tramos`: turnos de palabra (palabras seguidas del mismo hablante, con huecos de menos de 1 s).
- `segmentos`: por frase de la transcripción, quién dice la mayor parte; `mixto` si el otro dice más del 20%.
- `sinCara`: fracción de fotogramas sin cara en cada recuadro. Por encima de 0.2, el recuadro está mal o
  la persona se sale de cuadro, y la asignación pierde fiabilidad.
- `conf`: 0 = empate, 1 = solo uno mueve la boca.
- Límites: un "ajá" casi sin abrir la boca puede quedar sin asignar, y si los dos hablan a la vez
  gana el que más la mueve.

Requisitos: `mediapipe==0.10.21` en el Python de `PYTHON_HABLANTES` (en Windows, el 3.12; mediapipe
no corre en 3.14). El modelo (3.7 MB) se descarga solo la primera vez en `~/.cache/video-review/`.

## silencios.json
```json
{ "umbralDb": -32, "duracionMin": 0.35,
  "tramos": [ { "in": 73.80, "out": 76.12, "dur": 2.32 } ] }
```

## comentarios.json  (lo escribes tú desde la UI)
```json
{ "slug": "…", "items": [
  { "id": "c3", "t": 74.2, "tEnd": 79.0, "tipo": "corte",
    "texto": "aquí sale mucho 'este', límpialo",
    "estado": "abierto", "creado": "…" } ] }
```
`tipo`: `corte` · `subtitulo` · `grafico` · `nota`. Es lo que me dice qué herramienta usar
sin tener que deducirlo del texto. `estado`: `abierto` · `resuelto`.

## entregas/vN/cortes.json  (lo escribo yo)
```json
{ "version": "v2", "base": "original", "crossfade": 0.06,
  "conservar": [
    { "in": 0.0,   "out": 73.8,  "razon": "intro" },
    { "in": 76.1,  "out": 240.5, "razon": "corte de muletilla, comentario c3" } ] }
```
Cada segmento lleva `razon` para que corrijas el criterio, no el resultado.

## entregas/vN/nota.json
```json
{ "resumen": "Corté 14s de muletillas y ajusté 3 subtítulos.",
  "atiende": ["c1","c3","c7"],
  "dudas": ["en 2:41 no sé si la pausa es intencional"] }
```

## Frames
- `frames/m0000.jpg` … muestreo cada `FRAME_CADA` segundos (índice en `frames.json`).
- `frames/t134_50.jpg` … frame exacto pedido bajo demanda vía `GET /api/proyectos/:slug/frame?t=134.5`.

## entregas/vN/clips.json  (lo escribo yo)

Plan de clips verticales. Los tiempos van en coordenadas del **original**;
la app los rebasa sola al renderizar cada clip.

```json
{
  "formato": { "ancho": 1080, "alto": 1920, "disposicion": "apilado" },
  "fuente": {
    "contenido": { "y": 178, "alto": 362 },
    "personas": [
      { "nombre": "Cynthia Seinfeld", "x": 105, "ancho": 407 },
      { "nombre": "Fernando Velarde", "x": 736, "ancho": 407 }
    ]
  },
  "estilo": { "tamano": 60, "maxLinea": 26, "margenV": 150 },
  "correcciones": [["Talero", "Tablero"]],
  "clips": [
    { "id": "c01", "titulo": "Frank Gehry en el Perú",
      "in": 405.2, "out": 430.0,
      "gancho": "Frank Gehry en el Perú hubiera sido miserable",
      "razon": "nombre reconocible + afirmación tajante en los primeros 2 segundos" }
  ]
}
```

- `contenido` recorta el banner superior y la barra inferior del video fuente.
- `personas[].x` y `.ancho` son el recorte horizontal de cada cara, en píxeles del original.
- `disposicion`: `apilado` (dos cabezas, una encima de otra) o `recorte` (una sola persona
  a pantalla completa, eligiendo cuál con `"persona": 0|1` en el clip).
- `correcciones` son pares `[patrón, reemplazo]` que se aplican al texto del subtítulo.

### `cabecera`: franja de logos arriba de la vista apilada

```json
"formato": { "ancho": 1080, "alto": 1920, "disposicion": "apilado",
  "cabecera": { "alto": 360, "color": "#191A1A",
    "recortes": [ { "nombre": "situs", "x": 1596, "y": 932, "ancho": 270, "alto": 78,
                    "destAlto": 64, "destX": 797, "destY": 144, "colorkey": "#0f2226" } ] } }
```

Reserva `alto` px arriba, rellenos de `color`, y deja el resto al video. `pie` funciona igual abajo
(puede tener otro `color`). Valen para las tres disposiciones (`apilado`, `recorte`, `fondo`); en `fondo`,
`altoTira` y `tiraY` son fracciones del área que queda entre franjas y `brilloFondo` oscurece el difuminado.
`recortes` son logos tomados **del propio video fuente** (x/y/ancho/alto en px del original),
escalados a `destAlto` y puestos en `destX`/`destY` del vertical; `colorkey` quita su fondo
(`similitud` 0.12 y `mezcla` 0.08 por defecto). Sirve cuando el video trae los logos quemados
y no hay archivos: salen a la resolución de la fuente. Los logos con archivo oficial van como
gráfico HTML encima (primer uso: `2026-12-fernando-multifamily` v1).

### `tramos`: cortar silencios dentro de un clip

```json
{ "id": "c01", "in": 0.45, "out": 54.15,
  "tramos": [ { "in": 0.45, "out": 6.75, "razon": "intro" },
              { "in": 46.25, "out": 54.15, "razon": "segunda toma del cierre" } ] }
```

Lo que **se queda** del clip, como en `cortes.json`, pero dentro del clip: así un mismo render
tiene cortes de silencio **y** gráficos. Los pedazos se pegan con un fundido de audio de
`crossfade` s (del plan, 0.03 por defecto).

- Subtítulos: solo entran las palabras de los tramos, ya en el tiempo del clip cortado.
- Gráficos: `in`/`out` siguen en coordenadas del original; el motor los traduce, y la duración
  del WebM es la que queda tras los cortes. Por eso `datos.duracion` y los instantes internos
  de la animación van en tiempo **cortado**. Los valores de `datos` deben ser escalares: solo
  los strings de primer nivel se resuelven como archivos (`img1`, `img2`… en vez de una lista).
- `ajustes`: `[{ "in": 27.3, "out": 27.9, "mover": -0.85 }]` mueve las palabras que Whisper marcó
  tarde (o temprano) en esa ventana del original, solo para los subtítulos. La transcripción no se toca.
- `congelar` se traduce. `encuadre` (centros/énfasis) e `insertos` **no**: con tramos usa
  `recorte` simple.
- La previa en vivo del navegador todavía no conoce los tramos: el render es la referencia.

Los videos de celular vienen rotados: `meta.json` dice 1024x576 pero ffmpeg los entrega
derechos (576x1024), así que `fuente` se escribe en las medidas **derechas**.

### `congelar`: terminar la frase sin que entre la escena siguiente

```json
{ "id": "c01", "in": 97.45, "out": 129.87, "congelar": 129.55 }
```

Desde `congelar` hasta `out` la imagen se queda en el último fotograma previo y el audio sigue.
Para cuando el cambio de plano cae unas décimas antes de que termine la palabra: sin esto, o se
corta la palabra o se cuela la escena siguiente.

### Encuadre dinámico (`disposicion: "recorte"` + `encuadre`)

Para una sola cámara que se mueve (un recorrido), donde la ventana 9:16 tiene que
**seguir a quien habla** y hacer un **zoom suave de énfasis**:

```json
{ "id": "c02", "in": 931.2, "out": 990.6, "disposicion": "recorte",
  "encuadre": {
    "zoom": 1.18,
    "anclaY": 0,
    "centros": [ { "t": 931.2, "x": 1150 }, { "t": 940, "x": 640 } ],
    "enfasis": [ { "in": 962.3, "out": 964.6, "zoom": 1.08, "rampa": 0.5 } ]
  } }
```

- `zoom` base: con 1.18 se pierde un 15 % por abajo, que es donde suelen ir los rótulos
  quemados del original.
- `anclaY`: qué parte de la altura se conserva. 0 fija el borde superior (cabezas), 1 el inferior.
- `centros`: x del sujeto en píxeles del original en cada instante; entre dos puntos se hace un
  paneo lineal. Dos puntos a menos de 0.2 s equivalen a un corte.
- `enfasis`: multiplica el zoom base en esa ventana, entrando y saliendo en `rampa` segundos.

Todo en coordenadas del **original**. `encuadre` puede ir en la raíz del plan o por clip.

Por dentro es un `crop` de tamaño fijo cuya `x` sigue al sujeto, seguido de `zoompan`, que hace el
zoom y escala a la salida. La primera versión usaba `scale` con `eval=frame` y un tamaño distinto
por fotograma; en algunas versiones de ffmpeg eso se traducía en un clip que se volvía negro al
segundo. Ningún filtro cambia de tamaño entre fotogramas ahora.

Los gráficos WebM se decodifican con `libvpx-vp9` de forma explícita: el decodificador vp9
nativo de ffmpeg ignora el canal alfa y lo transparente salía negro.

## correcciones.json  (raíz del proyecto)

Nombres propios y términos que el reconocimiento de voz no puede acertar. Se escriben una
vez y valen para todos los subtítulos que se generen después, sin repetirlos en cada entrega.

```json
{ "reemplazos": [
    ["Talero", "Tablero"],
    ["Demás Consultoría", "Ve-Más Consultoría"]
] }
```

Cada par es `[patrón, reemplazo]`; el patrón es una expresión regular de JavaScript.
La transcripción original **no se toca**: es la salida cruda de Whisper y sirve de referencia.

## entregas/vN/cortes.json  (lo escribo yo)

Plan de corte no destructivo. El original no se toca; el resultado es un MP4 aparte.

```json
{
  "version": "v4", "base": "original",
  "crossfade": 0.03,
  "subtitulos": true,
  "estilo": { "tamano": 40, "margenV": 54 },
  "conservar": [
    { "in": 0.0,  "out": 73.8,  "razon": "intro" },
    { "in": 76.1, "out": 240.5, "razon": "corte de muletilla en 74s" }
  ]
}
```

- `conservar` lista lo que **se queda**, no lo que se quita: así el resultado es explícito
  y cada segmento puede llevar su `razon`.
- `crossfade` son los segundos de fundido de audio en cada empalme, para que el corte no
  suene a click. 0.03 es suficiente; por encima de 0.2 se ignora.
- `subtitulos: true` genera el `.ass` del video completo y **reubica los cues** en la línea
  de tiempo del resultado usando la tabla de `conservar`. Un cue que cae entero en un tramo
  eliminado se descarta; uno que queda partido se recorta al final de su tramo.

Al aplicarlo se escribe `renders/<proyecto>/cortes/<entrega>.mapa.json` con el desplazamiento
de cada tramo. Ese archivo es el que traduce cualquier tiempo del original al del render.

## Recalcular silencios

`POST /api/proyectos/:slug/silencios` con `{ "umbralDb": -28, "duracionMin": 0.4 }` vuelve a
correr `silencedetect` y reescribe `silencios.json`, sin repetir la transcripción. Desde la UI
está en el panel *Silencios detectados*. Subir el umbral (de -32 a -25) detecta más pausas,
porque el ruido de sala rara vez baja de -32 dB.

## entregas/vN/graficos.json + entregas/vN/graficos/*.html

Motion graphics. **`graficos.json` tiene que estar en la misma entrega que el `clips.json`
al que apunta**, porque los gráficos se referencian por id de clip. Si van en entregas
distintas, el motor no los encuentra y el clip se renderiza sin ellos, sin avisar.

El HTML vive junto a su entrega, no en el repo de la app: la identidad
cambia según el proyecto, así que cada gráfico se escribe a medida. Cuando un patrón se
repita lo bastante, ese sí se convierte en plantilla reutilizable.

```json
{ "graficos": [
  { "id": "g01", "clip": "c01", "archivo": "cita.html",
    "in": 405.4, "out": 411.5,
    "ancho": 1080, "alto": 1920, "x": 0, "y": 0,
    "datos": { "texto": "Frank Gehry en el Perú\nhubiera sido miserable" } }
] }
```

`in` y `out` van en coordenadas del original, como todo lo demás; el motor calcula solo
dónde cae dentro del clip.

### Cómo se escribe el HTML

Los datos llegan en `window.DATOS` antes de que corra nada de la página.

**Todo lo animado tiene que ser una animación CSS o de la Web Animations API.** El motor no
graba en tiempo real: fija el reloj de cada animación a un instante exacto y captura. Por eso
`setTimeout` y `requestAnimationFrame` **no funcionan**. Si necesitas algo que CSS no cubre,
expón `window.dibujar(t)` y el motor la llama con el segundo actual antes de cada captura.

El fondo debe ser transparente (`background: transparent`): la captura usa `omitBackground`,
y de ahí sale el canal alfa.

### El pipeline

```
HTML  →  Chrome headless, fotograma a fotograma  →  PNG con alfa  →  WebM (VP9, yuva420p)  →  overlay
```

Se captura fijando `animation.currentTime` en vez de grabar en tiempo real, así el resultado
es idéntico en cualquier máquina y reproducible entre iteraciones. El WebM se cachea y solo
se regenera si el HTML cambió, así que recomponer un clip es instantáneo.

`GET /api/proyectos/:slug/graficos/preview?entrega=v5&id=g01&t=0.8` devuelve un PNG con el
gráfico sobre un frame del clip, en un par de segundos. Es para iterar sin renderizar.

### Navegador

No se instala ninguno: se busca Chrome y, si no está, **Edge**, que viene en todo Windows.
Se puede forzar con `NAVEGADOR=` en el `.env`.

## referencias/<slug>/  — referencias de estilo

Videos cortos de otra persona cuyo estilo de edición se quiere replicar. Viven aparte de los
proyectos, porque describen un *cómo*, no un contenido.

El ingest es distinto al de un proyecto. Produce dos cosas:

**`medidas.json` — lo que se mide solo**

```json
{ "formato": { "ancho": 1080, "alto": 1920, "fps": 30, "vertical": true },
  "ritmo":   { "cortes": 14, "planoMedio": 2.1, "instantes": [1.9, 4.0, ...] },
  "habla":   { "palabrasPorMinuto": 186 },
  "audio":   { "lufs": -14.2, "rango": 4.1 },
  "color":   { "saturacionMedia": 132.5, "brilloMedio": 118.0 } }
```

**Las imágenes — lo que Claude tiene que mirar**

| Carpeta | Qué es | Para qué |
|---|---|---|
| `hojas/` | rejillas de 6×5 a 2 fotogramas por segundo | ritmo, encuadre, flujo general |
| `frames/` | fotograma entero en cada cambio de plano | gráficos, composición |
| `subtitulos/` | mitad inferior **sin escalar** | tipografía, contorno o caja, posición |

Los recortes van a resolución original a propósito: en miniatura no se distingue una grotesca
con contorno de una con caja, y eso es justo lo que hay que replicar.

**`estilo.json` — la conclusión**, la escribe Claude tras mirar las imágenes:

```json
{ "medido": { ... },
  "observado": { "subtitulos": "...", "graficos": "...", "encuadre": "..." },
  "aplicar":  { "subtitulos": { "maxLinea": 18, "tamano": 72 }, "clips": { "duracionObjetivo": 35 } } }
```

`aplicar` son los valores propuestos para el proyecto. **No se aplican solos**: se copian a mano
al `clips.json` o al estilo de subtítulos cuando convencen.

> Se replica el estilo, no los recursos. Los logos, plantillas o música de la referencia no se
> reutilizan.

## renders/<proyecto>/analisis/<entrega>__<clip>.json

Lo mismo que se mide en una referencia, aplicado a lo que producimos. Se genera con el botón
**Analizar salida** de cada clip, y su hoja de contactos usa el mismo formato (rejilla 6×5 a 2
fotogramas por segundo) para que las dos sean comparables mirándolas.

`GET /api/comparar?referencia=<slug>&slug=<proyecto>&entrega=v3&id=c01` devuelve la tabla:
cada fila lleva el valor de la referencia, el de la salida, la diferencia y si está dentro de
tolerancia.

El bloque `subtitulos` viene de `medirSubtitulos()`, que localiza la franja de texto por
contraste local sobre los fotogramas en crudo. Es una **estimación**: la altura, el centro, el
ancho y los colores son fiables; el alto de línea subestima de forma sistemática. Como
referencia y salida se miden igual, el sesgo se cancela en la comparación, pero el valor
absoluto no es el tamaño de fuente.

## Timeline editable

`web/js/timeline.js` no es un editor de video: es una **vista con manijas sobre los JSON que
ya existen**. Arrastrar el borde de un clip escribe en `clips.json`; arrastrar un gráfico
escribe en `graficos.json`. Si la interfaz tuviera su propio estado, el ida y vuelta con Claude
dejaría de funcionar.

- **Imantado a palabras.** Al arrastrar, el borde se pega al inicio o al final de la palabra
  más cercana usando los timestamps de la transcripción, dentro de una ventana del 2% del zoom
  actual. Cortar a media sílaba es el error típico al editar diálogo. Se puede desactivar.
- **Zoom** con la rueda (o los botones), forma de onda de fondo generada con `showwavespic` y
  cacheada, y las bandas de silencio y voz debajo.
- Todo lo que se edita a mano queda marcado con `editadoAMano`.

### Conflictos con las entregas

Si el usuario edita un clip y Claude entrega una versión nueva, ambos tocan el mismo archivo.
La regla acordada: **las ediciones a mano mandan.** Claude no pisa lo que lleve `editadoAMano`;
propone los cambios en una entrega nueva y el usuario decide.

## Previa en vivo (`web/js/vivo.js`)

El gráfico es HTML, así que para verlo **no hace falta renderizar**: se pone el mismo archivo en
un `iframe` sobre el `<video>` y se le fija el reloj de las animaciones a
`video.currentTime − grafico.in`. Es exactamente el mismo HTML que después se quema, así que no
hay diferencia entre la previa y el resultado.

La capa se dibuja al tamaño real del gráfico (1080×1920) y se escala con `transform`, de modo
que las medidas en píxeles del HTML significan lo mismo que en el render.

Los subtítulos se pintan igual, como HTML sobre el video, a partir de
`GET /api/proyectos/:slug/cues`. Cambiar el estilo se ve al instante en vez de costar un render.

Si el clip ya está renderizado, la previa va sobre él y es idéntica al resultado. Si no, va
sobre el original y se avisa de que falta el encuadre vertical.

## Un proyecto en dos máquinas

`meta.json` va versionado y guarda la ruta absoluta del video, que es la del equipo donde se
creó el proyecto. Para abrirlo en otro sin editar nada (y sin provocar un conflicto en cada
`pull`), se define en el `.env` de cada máquina:

```
VIDEOS_DIR=D:\Karina
```

Si la ruta de `meta.json` no existe aquí, se busca **el mismo nombre de archivo** dentro de
`VIDEOS_DIR`. Basta con que el video se llame igual en los dos equipos; la carpeta puede
cambiar.

Si tampoco está ahí, el proyecto se abre igual (transcripción, comentarios y entregas siguen
siendo legibles) y la portada avisa de que falta el video. Lo único que no funciona es
reproducir y renderizar.

## Imágenes y otros archivos de un gráfico

Van **en la misma carpeta que el HTML**, `entregas/vN/graficos/`, y se referencian con su
nombre a secas:

```html
<img src="01-titular.jpg">
```

Funciona igual en los dos contextos porque la ruta que sirve el HTML y la que sirve los
archivos comparten prefijo: `/api/proyectos/:slug/entregas/:entrega/graficos/:id/...`. En la
captura, Chrome abre el HTML por `file://` y la referencia relativa resuelve sola.

`pan.html` es la primera plantilla reutilizable: una imagen a pantalla completa que panea de
lado a lado, con fundido de entrada y salida. Sus parámetros van en `datos`:

| | |
|---|---|
| `archivo` | nombre de la imagen en esa carpeta |
| `duracion` | segundos del plano; debe coincidir con `out - in` |
| `direccion` | `izquierda-derecha` o `derecha-izquierda` |
| `recorrido` | cuánto se desplaza, en % del ancho. 12-16 se ve natural |
| `zoom` | ampliación extra sobre la mínima necesaria |
| `entrada` | segundos de fundido |
| `credito` | texto pequeño abajo a la izquierda |

Si el archivo de imagen no existe, **el gráfico no se genera**: se omite y el clip se renderiza
sin él, con un aviso en la terminal. No basta con ocultarlo dentro del HTML, porque un WebM
enteramente transparente se compone como un rectángulo negro sobre el video.

### Cuándo se regenera

El WebM se cachea junto a un archivo `.huella` que resume el HTML, los `datos` del gráfico, su
tamaño, su duración y la fecha y el peso de **cada archivo que referencia**. Si algo de eso
cambia, se regenera. Mirar solo la fecha del HTML no bastaba: corregir el nombre de una imagen
en `graficos.json` no lo tocaba, y se reutilizaba el WebM viejo.

### Orden de capas

Los gráficos se componen **debajo** de los subtítulos, para que un b-roll a pantalla completa
no tape el texto.

## Insertos de reacción

Un clip puede pedir ventanas donde la pantalla pasa a la **vista apilada**: quien habla arriba y
el otro abajo, a pantalla completa. Es el plano de reacción de siempre, sin salir del mismo
archivo de video.

```json
{ "id": "c01", "in": 211.24, "out": 264.42,
  "insertos": [ { "in": 224.8, "out": 228.3 } ],
  "fuenteInserto": { "contenido": {...}, "personas": [ {...}, {...} ] } }
```

`fuenteInserto` define los dos recortes; si no está, se usa el `fuente` del plan. Hace falta
porque el clip suele traer su propio `fuente` con una sola persona.

### El subtítulo sigue al encuadre

Mientras dura un inserto, los subtítulos se centran verticalmente (`{\an5}` por línea), que en
la vista apilada cae justo en la unión entre las dos cámaras. Fuera del inserto vuelven a su
posición normal.

Para que el salto sea exacto, los cues se **parten en las fronteras** del inserto: una frase que
empieza antes y termina dentro se divide en dos líneas, cada una con su posición.

### Una sola división de `[0:v]`

Usar `[0:v]` más de una vez en el mismo grafo funciona en unas versiones de ffmpeg y revienta
en otras. Por eso el flujo se parte **una sola vez arriba**, en tantas ramas como necesiten el
encuadre base y los insertos juntos, y cada filtro recibe las suyas. Lo mismo aplica al
`[dividido]`: la salida de un filtro se consume una vez, así que con varias ventanas hay que
duplicarlo con `split`.

## B-roll desde Pixabay

`scripts/buscar_broll.py` busca y descarga fotos de Pixabay (uso comercial, sin atribución)
directamente en la carpeta `graficos/` de una entrega, y apunta fuente y autor en
`broll-fuentes.json`. La clave va en `PIXABAY_API_KEY` (variable de entorno o `.env`), nunca en el repo.

```
python scripts/buscar_broll.py --destino <datos>/proyectos/<slug>/entregas/v1/graficos \
  --candidatas 4 --plano 01-ciudad "city aerial night" --plano 02-llaves "house keys"
python scripts/buscar_broll.py --destino ... --elegir 01-ciudad=2 --plano 01-ciudad "city aerial night"
```

`--candidatas N` deja N miniaturas por plano en `_candidatas/` para elegir a ojo (borrar antes
de hacer commit); `--elegir nombre=indice` baja otra de la lista. Cada foto se monta luego con
`pan.html` en `graficos.json`. Es stock genérico: sirve para conceptos, no para "este edificio".

## Plantillas de gráfico

`plantillas/` en el repo de la app guarda los patrones que ya se repiten: `pan.html` (imagen con
paneo) y `pregunta.html` (rótulo blanco con texto negro). Un gráfico busca su `archivo` primero
junto a su entrega y, si no está, entre las plantillas. Así un proyecto nuevo las usa sin
copiarlas, y cualquiera puede traer su versión propia poniendo un archivo con ese nombre.

## Presets de proyecto

`presets/<nombre>.json` en el repo de datos guarda el *look* de un proyecto: encuadre, maqueta,
estilo de subtítulos y la posición de cada tipo de gráfico. **No guarda tiempos ni textos**, que
son del video concreto.

- **Guardar look** en la sección Clips escribe el preset desde la entrega visible.
- El selector de al lado lo aplica a otra entrega: cambia encuadre y estilo de todos los clips
  sin tocar los cortes.

Sirve para que el segundo video de una serie no se arme copiando a mano lo del primero, que es
donde se pierden los detalles.

## Revisión previa

`GET /api/proyectos/:slug/revisar?entrega=v1`, o el botón **Revisar**. Comprueba sin renderizar:

- clips que empiezan o terminan a media frase, o que dejan oír la palabra siguiente
- clips fuera de la duración del video, o sin ninguna palabra dentro
- ids repetidos, gráficos que apuntan a un clip inexistente
- gráficos sin su HTML o sin sus imágenes
- gráficos o insertos que se salen del clip, o que se pisan entre sí
- `datos.duracion` que no cuadra con la ventana del gráfico

## pitidos.json  (raíz del proyecto)

Pitido de TV sobre las palabrotas (en inglés). La app crea la lista y la renderiza sola al terminar el
ingest, al guardar en el panel "Pitidos" y al pulsar "Traer entrega" si la lista llegó cambiada. Sale en
`renders/<slug>/pitidos/<slug>.mp4`; la imagen se copia sin recomprimir. Respaldo por consola:
`npm run pitidos -- <slug> [--render] [--rehacer]`.
El idioma se elige al crear el proyecto (`meta.idioma`: es, en o auto); sin él vale `WHISPER_LANG`.
```json
{ "idioma": "en", "frecuencia": 1000, "volumen": 0.1,
  "items": [ { "palabra": "fuck", "in": 2.12, "out": 2.55, "activo": true } ] }
```
Los tiempos tapan la palabra completa, con 0.05 s antes y 0.1 s después. Para añadir una palabra a mano
basta `in` y `out`. Salen con `activo: false` y `revisar` las que caen en silencio (Whisper las ubicó mal o
las inventó) y las sospechosas: palabras que Whisper suele poner en lugar de una palabrota ("catch that", "shut").

## audio.json  (raíz del proyecto)

Música y efectos. Los sonidos van en `proyectos/<slug>/audio/` y viajan por git (el repo de datos solo
ignora los audios fuera de esa carpeta). El render sale en `renders/<slug>/audio/`; la imagen se copia.

**Excepción a la regla de los tiempos:** aquí `in` y `out` son segundos de la pieza terminada, no del
original. La música tiene que sonar seguida aunque el clip lleve cortes. Cada pieza tiene su mezcla:

| base | pieza |
|---|---|
| `original` | el video original, con sus pitidos si los tiene al día |
| `clip:v1__c01` | clip ya renderizado de una entrega |
| `cortes:v1` | versión cortada de una entrega |

```json
{ "mezclas": { "clip:v1__c01": { "volumenVideo": 1, "items": [
  { "id": "a1", "archivo": "base.mp3", "pista": "musica", "in": 0, "out": 32.5, "desde": 4,
    "volumen": 0.5, "entrada": 0.5, "salida": 1.5, "bajarConVoz": true, "atenuacion": 0.25,
    "repetir": false, "nota": "entra en el golpe" } ] } } }
```
- `pista`: `musica` o `efectos`. `desde`: segundo del archivo donde empieza a sonar.
- `volumen`, `atenuacion` y `volumenVideo` van de 0 a 1. `atenuacion` multiplica al volumen mientras hay voz.
- La voz sale de la transcripción, pasada al tiempo de la pieza. Sin transcripción no baja nada.
- `web/js/mezcla.js` calcula el volumen para la previa y para el render: tocarlo cambia los dos.
- `npm run golpes -- <audio>` da tempo aproximado, golpes y volumen por segundo, para decidir dónde colocarlo.
