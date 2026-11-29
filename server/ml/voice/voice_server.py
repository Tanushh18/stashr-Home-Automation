"""
Jarvis's voice helper (server/utils/jarvisTts.js starts it and keeps it running, so models load once).
Protocol: one JSON line in on stdin {"id", "engine": "edge" | "kokoro", "text", "voice", "lang"}, one JSON line out on stdout
{"id", "ok", "audio": base64, "type"} or {"id", "ok": false, "error"}.
  edge:   Microsoft Edge neural voices through edge-tts (https://github.com/rany2/edge-tts, kept up to date with the service).
  kokoro: Kokoro-82M (Apache-2.0) through kokoro-onnx (https://github.com/thewh1teagle/kokoro-onnx), loaded on first use.
"""
import asyncio, base64, io, json, os, sys

HOME = os.environ.get("KOKORO_DIR", os.path.expanduser("~/stashr-voice/kokoro"))
_kokoro = None


def kokoro():
    global _kokoro
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(os.path.join(HOME, "kokoro-v1.0.int8.onnx"), os.path.join(HOME, "voices-v1.0.bin"))
    return _kokoro


def say_kokoro(text, voice, lang):
    import soundfile as sf
    lang = lang or ("hi" if voice[:1] == "h" else "en-gb" if voice[:1] == "b" else "en-us")
    samples, rate = kokoro().create(text, voice=voice, speed=1.0, lang=lang)
    buf = io.BytesIO()
    sf.write(buf, samples, rate, format="WAV", subtype="PCM_16")
    return buf.getvalue(), "audio/wav"


RATE = os.environ.get("JARVIS_EDGE_RATE", "+8%")


async def stream_edge(rid, text, voice):
    """Streams the MP3 as Microsoft makes it: one line per chunk, so the tablet starts playing after ~0.4 s."""
    import edge_tts
    n = 0
    async for chunk in edge_tts.Communicate(text, voice, rate=RATE).stream():
        if chunk["type"] == "audio":
            n += 1
            print(json.dumps({"id": rid, "chunk": base64.b64encode(chunk["data"]).decode()}), flush=True)
    if not n:
        raise RuntimeError("no audio")


async def say_edge(text, voice):
    import edge_tts
    out = bytearray()
    async for chunk in edge_tts.Communicate(text, voice, rate=RATE).stream():
        if chunk["type"] == "audio":
            out.extend(chunk["data"])
    if not out:
        raise RuntimeError("no audio")
    return bytes(out), "audio/mpeg"


print(json.dumps({"ready": True}), flush=True)
loop = asyncio.new_event_loop()
for line in sys.stdin:
    try:
        req = json.loads(line)
    except Exception:
        continue
    rid = req.get("id")
    try:
        text = str(req.get("text", ""))[:600]
        voice = str(req.get("voice") or "")
        if req.get("engine") == "edge" and req.get("stream"):
            loop.run_until_complete(asyncio.wait_for(stream_edge(rid, text, voice or "en-GB-RyanNeural"), 15))
            print(json.dumps({"id": rid, "ok": True, "done": True, "type": "audio/mpeg"}), flush=True)
            continue
        if req.get("engine") == "edge":
            audio, kind = loop.run_until_complete(asyncio.wait_for(say_edge(text, voice or "en-IN-NeerjaNeural"), 15))
        else:
            audio, kind = say_kokoro(text, voice or "af_heart", req.get("lang"))
        print(json.dumps({"id": rid, "ok": True, "audio": base64.b64encode(audio).decode(), "type": kind}), flush=True)
    except Exception as e:
        print(json.dumps({"id": rid, "ok": False, "error": str(e)[:200]}), flush=True)
