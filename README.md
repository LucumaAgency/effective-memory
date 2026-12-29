# video-review

Plataforma local para revisar video con ayuda de Claude: subtítulos, cortes de silencio y
motion graphics. Corre en tu PC, el video nunca se sube a ningún lado.

> Datos de proyectos: repo privado aparte, [`video-review-proyectos`](https://github.com/LucumaAgency/video-review-proyectos).
>
> - [`docs/BITACORA.md`](docs/BITACORA.md) — **empieza por aquí**: por qué está hecho así, qué se decidió y qué se rompió
> - [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md) — el diseño y los endpoints
> - [`docs/ESQUEMAS.md`](docs/ESQUEMAS.md) — el formato de cada archivo
> - [`docs/ESTILO.md`](docs/ESTILO.md) — cómo se aprende un estilo de edición ajeno, y cómo acelerarlo

## Instalación en Windows

```powershell
winget install Gyan.FFmpeg
winget install OpenJS.NodeJS.LTS
pip install faster-whisper
pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"   # solo si tienes GPU NVIDIA

git clone https://github.com/LucumaAgency/effective-memory.git video-review
git clone https://github.com/LucumaAgency/video-review-proyectos.git
cd video-review
copy .env.example .env      # ajusta DATA_REPO a la ruta del repo de datos
npm install
npm run doctor              # verifica ffmpeg, python, faster-whisper, GPU y repo
```

Cierra y reabre la terminal después del `winget` para que el PATH tome ffmpeg.

### GPU

Con una NVIDIA (una 3060 sirve de sobra) `faster-whisper` usa CUDA solo: `npm run doctor`
te dice si la detectó. Un video de 5 minutos con el modelo `medium` transcribe en ~20-30 s.
En CPU son varios minutos, pero funciona igual.

CUDA necesita además cuBLAS y cuDNN, que van en el `pip install` de arriba. En Windows esas
DLL no quedan en el PATH, así que `scripts/transcribir.py` registra sus carpetas al arrancar.
Si la GPU falla de todas formas, el script **reintenta solo en CPU** en vez de abortar el
ingest, y te lo dice en el log. Para forzar CPU y no esperar el reintento: `WHISPER_DEVICE=cpu`.

### Motores de transcripción mejores (opcional, gratis)

El motor de siempre (`faster`) a veces ubica una palabra ~1 s tarde y "se come" los "ehh"
estirando las palabras vecinas. Hay dos motores más, locales y gratis. Cada uno va en su
propio entorno de Python para no romper el que ya funciona:

```powershell
cd video-review
python -m venv venv-wx
venv-wx\Scripts\pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu121
venv-wx\Scripts\pip install whisperx

python -m venv venv-wt
venv-wt\Scripts\pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu121
venv-wt\Scripts\pip install whisper-timestamped
```

En el `.env`:

```
PYTHON_WHISPERX=venv-wx\Scripts\python.exe
PYTHON_TIMESTAMPED=venv-wt\Scripts\python.exe
```

Compáralos con un proyecto que ya tengas (no toca su `transcript.json`):

```
npm run comparar -- 2026-11-wsp-carlos
```

Deja los resultados en `proyectos/<slug>/comparar/` y un `resumen.txt`. Pide revisión para
que Claude los vea. Si uno gana, ponlo en `TRANSCRIPTOR=` y desde ahí lo usan los ingests nuevos.
La primera vez cada motor descarga su modelo (WhisperX baja además el de alineado en español).

## Uso

```
iniciar.bat          (o: npm start)
```

Abre `http://localhost:5180`.

1. Pega la ruta local del video y crea el proyecto. Arranca el ingest: metadata, silencios,
   frames cada 10 s y transcripción con timestamps por palabra.
2. Mira el video en el dashboard. La timeline muestra los silencios en rojo, los tramos con
   voz en azul y los **huecos** (hay voz pero ninguna palabra: casi siempre un "ehh") rayados en
   amarillo; también salen listados bajo los silencios. Comenta en el segundo exacto y marca el tipo: `corte`, `subtítulo`, `gráfico` o `nota`.
3. **Pedir revisión** sube el contexto al repo de datos.
4. Claude lo lee, trabaja y devuelve una entrega en `entregas/vN/`.
5. **Traer entrega** hace el pull.
6. En el panel de Entregas, **Ver preview** quema los subtítulos sobre el tramo que elijas
   y lo deja reproducible en el mismo player. El selector de arriba alterna entre el
   original y cada preview.

Atajos: `espacio` play/pausa · `←/→` 2 s · `C` comentar en el segundo actual.

## Configuración (`.env`)

| Variable | Por defecto | Qué hace |
|---|---|---|
| `DATA_REPO` | — | ruta local del repo de datos |
| `PORT` | 5180 | puerto del dashboard |
| `WHISPER_MODEL` | medium | `small` si quieres más velocidad, `large-v3` más precisión |
| `WHISPER_DEVICE` | auto | `cuda` o `cpu` para forzar |
| `PYTHON_HABLANTES` | `PYTHON` | Python con `mediapipe==0.10.21` para **Detectar quién habla** |
| `TRANSCRIPTOR` | faster | `whisperx` (tiempos exactos por palabra) o `timestamped` (además marca muletillas) |
| `PYTHON_WHISPERX` / `PYTHON_TIMESTAMPED` | — | Python del entorno de cada motor; vacío = `PYTHON` |
| `FRAME_CADA` | 10 | segundos entre frames del muestreo |
| `SILENCIO_DB` | -32 | umbral de silencio; sube a -26 si tu audio tiene ruido de fondo |
| `SILENCIO_MIN` | 0.35 | duración mínima para contar como silencio |

Las previews se guardan en `<DATA_REPO>/renders/<proyecto>/` y están fuera del control de
versiones: son binarios y se regeneran cuando haga falta.

## Timeline

Debajo del player hay una timeline con zoom, forma de onda y una pista por cosa: clips,
gráficos y comentarios. Los bordes se arrastran y **se imantan a los límites de palabra** de la
transcripción, para no cortar a media sílaba. Cada arrastre escribe en el JSON correspondiente.

## Música y efectos

Panel debajo de la timeline. **+ Audio** (o soltar el archivo ahí) lo coloca en el segundo actual del
video. Los bloques se arrastran, se recortan por los bordes y tienen volumen, fundidos, bucle y bajada
automática cuando alguien habla. Se oye al dar play; **Renderizar con audio** saca el MP4. Para ponerlo
sobre un clip, el botón **Música** de su tarjeta. Claude edita lo mismo en `audio.json`.

## Motion graphics

Se pide comentando en un clip con tipo `gráfico`. Claude escribe el HTML animado y lo entrega
en `entregas/vN/graficos/`. La app lo captura fotograma a fotograma con Chrome (o Edge), lo
guarda como WebM con alfa y lo compone sobre el clip. El botón **vista previa** monta la **previa en vivo**: el mismo HTML en un iframe sobre el
video, con su reloj atado al reproductor. Mueves el gráfico en la timeline y lo ves moverse,
sin renderizar nada.

## Referencias de estilo

`/referencias.html` (enlace en la portada). Se le da la ruta de un video corto de otra persona
y la app mide lo objetivo (ritmo de corte, sonoridad, color, palabras por minuto) y extrae las
imágenes que Claude necesita mirar: hojas de contacto, fotogramas en cada cambio de plano y
recortes **sin escalar** de la zona del subtítulo, que es donde se ve la tipografía.

Claude escribe después un `estilo.json` con lo observado y unos valores propuestos, que se
copian a mano donde convenzan.

Y al revés: el botón **Analizar salida** de cada clip lo mide con la misma vara y, si eliges
una referencia en el selector de la sección Clips, muestra la tabla de diferencias con las
medidas fuera de tolerancia marcadas. Así se cierra el bucle sin tener que explicar nada.

## Antes de renderizar

El botón **Revisar** de la sección Clips comprueba la entrega sin gastar un render: cortes a
media frase, palabras de más al final, gráficos sin su imagen, solapes entre insertos y b-roll.

**Guardar look** guarda el encuadre y el estilo de un proyecto como preset, y el selector de al
lado lo aplica a otro. Los tiempos y los textos no se tocan.

## Estado

- **Fase 1 · circuito completo** — listo: ingest, dashboard, comentarios, push/pull.
- **Fase 3 · subtítulos** — preview funcionando: quemado de `.ass`/`.srt` desde la UI.
- **Clips verticales** — funcionando: `clips.json` en una entrega genera cortes 1080x1920
  con subtítulos quemados y los tiempos rebasados a cada clip. Cada clip admite sus propios
  comentarios, que se guardan en coordenadas del original y aparecen también en la timeline.
- **Fase 2 · cortes** — funcionando: `cortes.json` genera el video recortado, con los
  subtítulos reubicados en la nueva línea de tiempo y un mapa de traducción de tiempos.
  El umbral de detección de silencios se puede recalcular desde la UI.

