"""Quien habla en cada momento, mirando la boca de cada persona.

Para videos de pantalla partida (una videollamada, una entrevista a dos
camaras): cada persona esta siempre en su propio recuadro, asi que basta con
medir cuanto se mueve su boca. Se usa el blendshape `jawOpen` del Face
Landmarker de MediaPipe; lo que delata al que habla no es tener la boca
abierta sino que se ABRA Y CIERRE, asi que la senal es la variacion de
`jawOpen` en una ventana corta.

Despues cada palabra de transcript.json se asigna a la persona con mas
actividad durante esa palabra. Sin modelos de voz: no necesita cuentas ni GPU.

    python scripts/hablantes.py <video> <proyecto_dir> --personas '<json>' \
        [--fps 10] [--ffmpeg ffmpeg] [--modelo ruta.task]

<personas> es la lista de recortes en px del original:
    [{"nombre": "Fernando", "x": 1074, "y": 296, "ancho": 650, "alto": 470}, ...]

Escribe <proyecto_dir>/hablantes.json. Progreso por stderr: "PROGRESO <0-100>".
"""
import argparse
import json
import math
import os
import subprocess
import sys
import urllib.request

MODELO_URL = ('https://storage.googleapis.com/mediapipe-models/face_landmarker/'
              'face_landmarker/float16/1/face_landmarker.task')
ANCHO_ANALISIS = 320      # px: la cara ocupa buena parte del recuadro, sobra
VENTANA = 0.5             # s: ventana de la senal de actividad
MARGEN_PALABRA = 0.12     # s: se mira un poco antes y despues de cada palabra
MIN_ACTIVIDAD = 0.008     # por debajo, nadie mueve la boca: no se asigna
UNIR_HUECO = 1.0          # s: palabras del mismo hablante separadas por menos, mismo tramo


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def modelo_local(ruta):
    if ruta and os.path.exists(ruta):
        return ruta
    destino = ruta or os.path.join(os.path.expanduser('~'), '.cache', 'video-review',
                                   'face_landmarker.task')
    if not os.path.exists(destino):
        os.makedirs(os.path.dirname(destino), exist_ok=True)
        log(f'Descargando el modelo de caras (3.7 MB) en {destino}')
        urllib.request.urlretrieve(MODELO_URL, destino)
    return destino


def par(v):
    return max(0, int(round(float(v))) & ~1)


def duracion_video(ffmpeg, video):
    r = subprocess.run([ffmpeg, '-hide_banner', '-i', video], capture_output=True, text=True)
    for linea in r.stderr.splitlines():
        linea = linea.strip()
        if linea.startswith('Duration:'):
            h, m, s = linea.split(',')[0].split()[1].split(':')
            return int(h) * 3600 + int(m) * 60 + float(s)
    return 0.0


def jaw_open_de(video, p, fps, ffmpeg, modelo, al_avanzar):
    """Serie de jawOpen (None si no hay cara) a `fps` muestras por segundo."""
    import numpy as np
    import mediapipe as mp
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision

    w, h, x, y = par(p['ancho']), par(p['alto']), par(p['x']), par(p['y'])
    alto_a = par(h * ANCHO_ANALISIS / w) or 2
    cmd = [ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', video, '-an',
           '-vf', f'fps={fps},crop={w}:{h}:{x}:{y},scale={ANCHO_ANALISIS}:{alto_a}',
           '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    opciones = vision.FaceLandmarkerOptions(
        base_options=mpt.BaseOptions(model_asset_path=modelo),
        running_mode=vision.RunningMode.VIDEO,
        num_faces=1, output_face_blendshapes=True)
    tam = ANCHO_ANALISIS * alto_a * 3
    serie = []
    with vision.FaceLandmarker.create_from_options(opciones) as detector, \
            subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        i = 0
        while True:
            buf = proc.stdout.read(tam)
            if len(buf) < tam:
                break
            img = np.frombuffer(buf, np.uint8).reshape(alto_a, ANCHO_ANALISIS, 3)
            res = detector.detect_for_video(
                mp.Image(image_format=mp.ImageFormat.SRGB, data=img), int(i * 1000 / fps))
            valor = None
            if res.face_blendshapes:
                for b in res.face_blendshapes[0]:
                    if b.category_name == 'jawOpen':
                        valor = float(b.score)
                        break
            serie.append(valor)
            i += 1
            if i % 200 == 0:
                al_avanzar(i)
    return serie


def actividad(serie, fps):
    """Media de |d jawOpen| en una ventana centrada: alta cuando la boca se abre y cierra."""
    n = len(serie)
    d = [0.0] * n
    for i in range(1, n):
        a, b = serie[i - 1], serie[i]
        d[i] = abs(b - a) if a is not None and b is not None else 0.0
    medio = max(1, int(round(VENTANA * fps / 2)))
    acum = [0.0]
    for v in d:
        acum.append(acum[-1] + v)
    out = []
    for i in range(n):
        a, b = max(0, i - medio), min(n, i + medio + 1)
        out.append((acum[b] - acum[a]) / (b - a))
    return out


def media_en(serie, fps, t0, t1):
    a = max(0, int(math.floor(t0 * fps)))
    b = min(len(serie), int(math.ceil(t1 * fps)) + 1)
    if b <= a:
        return 0.0
    return sum(serie[a:b]) / (b - a)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('video')
    ap.add_argument('proyecto')
    ap.add_argument('--personas', required=True)
    ap.add_argument('--fps', type=float, default=10)
    ap.add_argument('--ffmpeg', default='ffmpeg')
    ap.add_argument('--modelo', default=None)
    args = ap.parse_args()

    personas = json.loads(args.personas)
    if len(personas) < 2:
        sys.exit('Hacen falta al menos dos personas con su recorte')
    modelo = modelo_local(args.modelo)
    fps = args.fps
    total = duracion_video(args.ffmpeg, args.video) * fps * len(personas) or 1

    hechos = [0]
    series, act = [], []
    for k, p in enumerate(personas):
        log(f'Analizando a {p.get("nombre", k)}')
        base = hechos[0]
        serie = jaw_open_de(args.video, p, fps, args.ffmpeg, modelo,
                            lambda i: log(f'PROGRESO {min(99, int((base + i) / total * 100))}'))
        hechos[0] += len(serie)
        sin_cara = sum(1 for v in serie if v is None)
        log(f'  {len(serie)} muestras, sin cara en {sin_cara}')
        series.append(serie)
        act.append(actividad(serie, fps))

    transcript_f = os.path.join(args.proyecto, 'transcript.json')
    with open(transcript_f, encoding='utf-8') as f:
        transcript = json.load(f)

    # Cada palabra, a quien mas mueve la boca mientras se dice.
    palabras = []
    for s in transcript.get('segmentos', []):
        for w in s.get('palabras', []):
            puntos = [media_en(a, fps, w['in'] - MARGEN_PALABRA, w['out'] + MARGEN_PALABRA) for a in act]
            orden = sorted(range(len(puntos)), key=lambda i: -puntos[i])
            mejor, segundo = puntos[orden[0]], puntos[orden[1]]
            if mejor < MIN_ACTIVIDAD:
                quien, conf = None, 0.0
            else:
                quien, conf = orden[0], (mejor - segundo) / mejor
            palabras.append({'in': w['in'], 'out': w['out'], 'p': w['p'], 'quien': quien, 'conf': conf, 'seg': s['id']})

    # Una palabra suelta en medio de otro hablante, con poca diferencia, es ruido.
    for i in range(1, len(palabras) - 1):
        a, b, c = palabras[i - 1], palabras[i], palabras[i + 1]
        if a['quien'] is not None and a['quien'] == c['quien'] != b['quien'] and b['conf'] < 0.35:
            b['quien'], b['conf'] = a['quien'], 0.0

    tramos = []
    for w in palabras:
        if w['quien'] is None:
            continue
        t = tramos[-1] if tramos else None
        if t and t['persona'] == w['quien'] and w['in'] - t['out'] <= UNIR_HUECO:
            t['out'] = w['out']
            t['_conf'].append(w['conf'])
            t['palabras'] += 1
        else:
            tramos.append({'in': w['in'], 'out': w['out'], 'persona': w['quien'],
                           'palabras': 1, '_conf': [w['conf']]})
    for t in tramos:
        t['nombre'] = personas[t['persona']].get('nombre', f'Persona {t["persona"] + 1}')
        t['conf'] = round(sum(t.pop('_conf')) / t['palabras'], 2)
        t['in'], t['out'] = round(t['in'], 2), round(t['out'], 2)

    # Por segmento de la transcripcion: quien dice la mayor parte, y si se mezclan.
    segmentos = []
    for s in transcript.get('segmentos', []):
        dur = [0.0] * len(personas)
        for w in (x for x in palabras if x['seg'] == s['id'] and x['quien'] is not None):
            dur[w['quien']] += w['out'] - w['in']
        tot = sum(dur)
        if not tot:
            segmentos.append({'id': s['id'], 'persona': None})
            continue
        orden = sorted(range(len(dur)), key=lambda i: -dur[i])
        segmentos.append({'id': s['id'], 'persona': orden[0],
                          'parte': round(dur[orden[0]] / tot, 2),
                          'mixto': dur[orden[1]] / tot > 0.2})

    # Senal reducida a 5 por segundo, para dibujarla en la timeline.
    paso = max(1, int(round(fps / 5)))
    salida = {
        'motor': 'mediapipe-jawOpen',
        'fps': fps,
        'personas': [{k: p[k] for k in ('nombre', 'x', 'y', 'ancho', 'alto') if k in p} for p in personas],
        'sinCara': [round(sum(1 for v in s if v is None) / max(1, len(s)), 3) for s in series],
        'tramos': tramos,
        'segmentos': segmentos,
        'palabras': [{'in': w['in'], 'quien': w['quien'], 'conf': round(w['conf'], 2)} for w in palabras],
        'senal': {'fps': fps / paso,
                  'valores': [[round(sum(a[i:i + paso]) / len(a[i:i + paso]), 3) for i in range(0, len(a), paso)]
                              for a in act]}
    }
    with open(os.path.join(args.proyecto, 'hablantes.json'), 'w', encoding='utf-8') as f:
        json.dump(salida, f, ensure_ascii=False)
        f.write('\n')
    resumen = {}
    for t in tramos:
        resumen[t['nombre']] = resumen.get(t['nombre'], 0) + (t['out'] - t['in'])
    log('PROGRESO 100')
    log('Listo: ' + ', '.join(f'{k} {v:.0f}s' for k, v in resumen.items()))


if __name__ == '__main__':
    main()
