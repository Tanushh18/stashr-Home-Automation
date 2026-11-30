"""
Progress of a Jarvis model install, written step by step to <work>/install.json so the Jarvis page can show where it is
(server/utils/jarvisInstall.js reads it). Standard library only. The server creates the file with every step "pending" (the
first three already done by the upload route); the installer (install_adapter.py) takes it over and updates its own steps.

  p = Progress.open(path, name)      p.start("merge")   p.done("merge", "6.2 GB")   p.skip("quantize", "why")   p.fail("create", "why")
  p.finish(True)                     p.fail_running("why") + p.finish(False) when the process ends without finishing
"""
import json, os, tempfile, time

STEPS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "install_steps.json")))


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class Progress:
    def __init__(self, path, doc):
        self.path, self.doc = path, doc

    @classmethod
    def open(cls, path, name=""):
        try:
            doc = json.load(open(path))
        except Exception:
            doc = None
        if not doc or doc.get("finishedAt"):
            doc = {"name": name, "startedAt": _now(), "steps": [{"id": s["id"], "label": s["label"], "status": "pending"} for s in STEPS]}
        doc["pid"] = os.getpid()
        p = cls(path, doc)
        p._save()
        return p

    def _save(self):
        self.doc["updatedAt"] = _now()
        d = os.path.dirname(self.path) or "."
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=d, prefix=".install-", suffix=".json")
        with os.fdopen(fd, "w") as f:
            json.dump(self.doc, f)
        os.replace(tmp, self.path)

    def _step(self, sid):
        for s in self.doc["steps"]:
            if s["id"] == sid:
                return s
        s = {"id": sid, "label": sid, "status": "pending"}
        self.doc["steps"].append(s)
        return s

    def start(self, sid, detail=""):
        s = self._step(sid)
        s.update(status="running", startedAt=_now(), detail=detail)
        s.pop("endedAt", None)
        self._save()

    def _end(self, sid, status, detail):
        s = self._step(sid)
        s.update(status=status, endedAt=_now(), detail=detail)
        s.setdefault("startedAt", s["endedAt"])
        self._save()

    def done(self, sid, detail=""):
        self._end(sid, "done", detail)

    def skip(self, sid, detail=""):
        self._end(sid, "skipped", detail)

    def fail(self, sid, detail=""):
        self._end(sid, "failed", detail)

    def fail_running(self, detail=""):
        running = [s for s in self.doc["steps"] if s["status"] == "running"]
        for s in running:
            s.update(status="failed", endedAt=_now(), detail=detail)
        if not running:
            nxt = next((s for s in self.doc["steps"] if s["status"] == "pending"), None)
            if nxt:
                nxt.update(status="failed", endedAt=_now(), detail=detail)
        self._save()

    @property
    def finished(self):
        return bool(self.doc.get("finishedAt"))

    def finish(self, ok, detail=""):
        self.doc.update(finishedAt=_now(), ok=bool(ok), result=detail)
        self._save()
