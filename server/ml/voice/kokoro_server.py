"""
Kokoro text-to-speech for Jarvis (server/utils/jarvisTts.js starts this and keeps it running, so the model loads once).
Protocol: one JSON line in on stdin {"id", "text", "voice", "lang", "speed"}, one JSON line out on stdout
{"id", "ok", "wav": base64} or {"id", "ok": false, "error"}. Model files live next to the venv (KOKORO_DIR).
Kokoro-82M (Apache-2.0) through kokoro-onnx: https://github.com/thewh1teagle/kokoro-onnx
"""
import base64, io, json, os, sys

import soundfile as sf
from kokoro_onnx import Kokoro

HOME = os.environ.get("KOKORO_DIR", os.path.expanduser("~/stashr-voice/kokoro"))
kokoro = Kokoro(os.path.join(HOME, "kokoro-v1.0.int8.onnx"), os.path.join(HOME, "voices-v1.0.bin"))
print(json.dumps({"ready": True}), flush=True)

for line in sys.stdin:
    try:
        req = json.loads(line)
    except Exception:
        continue
    rid = req.get("id")
    try:
        text = str(req.get("text", ""))[:600]
        voice = str(req.get("voice") or "af_heart")
        lang = str(req.get("lang") or ("hi" if voice[:1] == "h" else "en-gb" if voice[:1] == "b" else "en-us"))
        samples, rate = kokoro.create(text, voice=voice, speed=float(req.get("speed") or 1.0), lang=lang)
        buf = io.BytesIO()
        sf.write(buf, samples, rate, format="WAV", subtype="PCM_16")
        print(json.dumps({"id": rid, "ok": True, "wav": base64.b64encode(buf.getvalue()).decode()}), flush=True)
    except Exception as e:
        print(json.dumps({"id": rid, "ok": False, "error": str(e)[:200]}), flush=True)
