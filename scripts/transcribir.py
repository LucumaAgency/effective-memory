#!/usr/bin/env python3
"""Transcribe un video y escribe transcript.json.

Timestamps por palabra, en coordenadas del video ORIGINAL.

Tres motores (--motor), todos gratis y locales; el video no sale de la PC:
  faster       faster-whisper (el de siempre). Rapido, pero a veces ubica una
               palabra ~1 s tarde y estira las vecinas sobre los "ehh".
  whisperx     faster-whisper + realineado de cada palabra contra el audio
               (wav2vec2 para espanol). Tiempos exactos: los "ehh" quedan como
               huecos entre palabras. Licencia BSD-2.
  timestamped  whisper-timestamped con detect_disfluencies: ademas marca las
               muletillas, que se guardan aparte en "rellenos". AGPL-3.0.
Cada motor puede vivir en su propio entorno de Python (ver README).
Reporta "PROGRESO <0..1>" por stderr para que el server muestre avance.

En Windows registra las DLL de CUDA que instala pip (nvidia-cublas-cu12,
nvidia-cudnn-cu12), que no quedan en el PATH. Si la GPU falla de todas
formas, reintenta en CPU en vez de abortar el ingest.
"""
import argparse, json, os, sys

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")


def registrar_dlls_cuda():
    """Anade al buscador de DLL las carpetas bin de los paquetes nvidia-*-cu12."""
    if sys.platform != "win32":
        return []
    try:
        import nvidia
    except ImportError:
        return []
    encontradas = []
    for raiz in nvidia.__path__:
        for paquete in sorted(os.listdir(raiz)):
            binario = os.path.join(raiz, paquete, "bin")
            if os.path.isdir(binario):
                try:
                    os.add_dll_directory(binario)
                    os.environ["PATH"] = binario + os.pathsep + os.environ.get("PATH", "")
                    encontradas.append(paquete)
                except OSError:
                    pass
    return encontradas


def transcribir(WhisperModel, entrada, idioma, modelo, device, compute):
    m = WhisperModel(modelo, device=device, compute_type=compute)
    segmentos_it, info = m.transcribe(
        entrada,
        language=None if idioma in ("", "auto") else idioma,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=300),
    )
    total = info.duration or 1.0
    segmentos = []
    for s in segmentos_it:
        segmentos.append({
            "id": len(segmentos),
            "in": round(s.start, 3),
            "out": round(s.end, 3),
            "texto": s.text.strip(),
            "palabras": [
                {"p": w.word.strip(), "in": round(w.start, 3), "out": round(w.end, 3)}
                for w in (s.words or [])
            ],
        })
        print(f"PROGRESO {min(s.end / total, 1.0):.4f}", file=sys.stderr, flush=True)
    return info, segmentos


def a_segmentos(crudos, total):
    """Normaliza la salida de whisperx/timestamped al formato de transcript.json.

    Las palabras sin tiempo (whisperx no alinea numeros como "10") se
    interpolan entre las vecinas para que ningun consumidor reciba None.
    """
    segmentos, rellenos = [], []
    for s in crudos:
        palabras = []
        for w in s.get("words") or []:
            texto = (w.get("word") or w.get("text") or "").strip()
            if not texto:
                continue
            ini, fin = w.get("start"), w.get("end")
            if texto == "[*]":   # muletilla detectada por whisper-timestamped
                if ini is not None and fin is not None:
                    rellenos.append({"in": round(ini, 3), "out": round(fin, 3)})
                continue
            palabras.append({"p": texto, "in": ini, "out": fin})
        # interpolar huecos de alineado
        for i, w in enumerate(palabras):
            if w["in"] is None or w["out"] is None:
                prev = next((x["out"] for x in reversed(palabras[:i]) if x["out"] is not None), s.get("start", 0))
                nxt = next((x["in"] for x in palabras[i + 1:] if x["in"] is not None), s.get("end", prev))
                w["in"] = w["in"] if w["in"] is not None else prev
                w["out"] = w["out"] if w["out"] is not None else max(w["in"], nxt)
            w["in"], w["out"] = round(w["in"], 3), round(w["out"], 3)
        ini = palabras[0]["in"] if palabras else s.get("start", 0)
        fin = palabras[-1]["out"] if palabras else s.get("end", 0)
        segmentos.append({
            "id": len(segmentos),
            "in": round(ini, 3), "out": round(fin, 3),
            "texto": (s.get("text") or "").replace("[*]", "").strip(),
            "palabras": palabras,
        })
        print(f"PROGRESO {min(fin / (total or 1), 1.0):.4f}", file=sys.stderr, flush=True)
    return segmentos, rellenos


def transcribir_whisperx(entrada, idioma, modelo, device, compute):
    import whisperx
    audio = whisperx.load_audio(entrada)
    total = len(audio) / 16000
    m = whisperx.load_model(modelo, device, compute_type=compute,
                            language=None if idioma in ("", "auto") else idioma)
    print("PROGRESO 0.05", file=sys.stderr, flush=True)
    r = m.transcribe(audio, batch_size=8)
    lang = r.get("language") or idioma
    print("[whisper] alineando palabras contra el audio", file=sys.stderr, flush=True)
    alin, metadatos = whisperx.load_align_model(language_code=lang, device=device)
    r = whisperx.align(r["segments"], alin, metadatos, audio, device, return_char_alignments=False)
    segmentos, rellenos = a_segmentos(r["segments"], total)
    return lang, total, segmentos, rellenos


def transcribir_timestamped(entrada, idioma, modelo, device, compute):
    import whisper_timestamped as wt
    audio = wt.load_audio(entrada)
    total = len(audio) / 16000
    m = wt.load_model(modelo, device="cuda" if device == "cuda" else "cpu")
    print("PROGRESO 0.05", file=sys.stderr, flush=True)
    # vad=False: con True baja silero de torch.hub y se queda esperando un "y/N".
    # Los silencios ya los detecta ffmpeg en el ingest.
    r = wt.transcribe(m, audio, language=None if idioma in ("", "auto") else idioma,
                      vad=False, detect_disfluencies=True, beam_size=5, best_of=5,
                      temperature=(0.0, 0.2, 0.4, 0.6, 0.8, 1.0))
    segmentos, rellenos = a_segmentos(r["segments"], total)
    return r.get("language") or idioma, total, segmentos, rellenos


def transcribir_faster(entrada, idioma, modelo, device, compute):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("Falta faster-whisper. Instala:  pip install faster-whisper")
    info, segmentos = transcribir(WhisperModel, entrada, idioma, modelo, device, compute)
    return info.language, info.duration or 0, segmentos, []


MOTORES = {
    "faster": transcribir_faster,
    "whisperx": transcribir_whisperx,
    "timestamped": transcribir_timestamped,
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("entrada")
    ap.add_argument("salida")
    ap.add_argument("--modelo", default="medium")
    ap.add_argument("--device", default="auto")     # auto | cuda | cpu
    ap.add_argument("--idioma", default="es")
    ap.add_argument("--motor", default="faster", choices=sorted(MOTORES))
    a = ap.parse_args()
    motor = MOTORES[a.motor]

    dlls = registrar_dlls_cuda()
    if dlls:
        print(f"[whisper] DLL CUDA registradas: {', '.join(dlls)}", file=sys.stderr)

    device = a.device
    if device == "auto":
        device = "cpu"
        try:
            import ctranslate2
            device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
        except Exception:
            try:
                import torch
                device = "cuda" if torch.cuda.is_available() else "cpu"
            except Exception:
                pass

    intentos = [(device, "float16" if device == "cuda" else "int8")]
    if device == "cuda":
        intentos.append(("cpu", "int8"))   # respaldo si faltan cuBLAS o cuDNN

    ultimo = None
    for dev, compute in intentos:
        try:
            print(f"[whisper] motor={a.motor} modelo={a.modelo} device={dev} compute={compute}", file=sys.stderr, flush=True)
            idioma, duracion, segmentos, rellenos = motor(a.entrada, a.idioma, a.modelo, dev, compute)
            break
        except ImportError as e:
            sys.exit(f"Falta el motor {a.motor} en este Python ({sys.executable}): {e}")
        except Exception as e:
            ultimo = e
            print(f"[whisper] fallo en {dev}: {e}", file=sys.stderr, flush=True)
            if dev == "cpu":
                sys.exit(
                    f"La transcripcion fallo tambien en CPU: {e}"
                )
            print("[whisper] reintentando en CPU (mas lento)...", file=sys.stderr, flush=True)
    else:
        sys.exit(f"La transcripcion fallo: {ultimo}")

    os.makedirs(os.path.dirname(os.path.abspath(a.salida)), exist_ok=True)
    with open(a.salida, "w", encoding="utf8") as f:
        datos = {
            "idioma": idioma,
            "motor": a.motor,
            "modelo": a.modelo,
            "device": dev,
            "duracion": round(duracion or 0, 3),
            "segmentos": segmentos,
        }
        if a.motor == "timestamped":
            datos["rellenos"] = rellenos
        json.dump(datos, f, ensure_ascii=False, indent=2)
    print(f"[whisper] {len(segmentos)} segmentos en {dev} -> {a.salida}", file=sys.stderr)


if __name__ == "__main__":
    main()
