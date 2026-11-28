"""Scores a Qwen model (optionally with a LoRA adapter) on the held-out LinkedIn questions.
   python evaluate.py <model> <data_dir> [adapter_dir]
Right = the expected answer when it is sure, or "not sure" for a question that must come to you. A sure answer that is wrong counts
separately: that is the costly mistake (it would go out in an application)."""
import json, re, sys, time
from mlx_lm import load, generate

model_id, data = sys.argv[1], sys.argv[2]
adapter = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
GATE = "--gate" in sys.argv
model, tok = load(model_id, adapter_path=adapter)
cases = [json.loads(l) for l in open(f"{data}/test-cases.jsonl")]

def fits(ans, c):
    a = str(ans).strip().lower()
    if c["kind"] == "number":
        m = re.search(r"-?\d+(?:\.\d+)?", a.replace(",", ""))
        a = m.group(0) if m else a
    exp = c["expect"] if isinstance(c["expect"], list) else [c["expect"]]
    if isinstance(c["expect"], str) and c["expect"].startswith("NOT:"):
        return len(a) > 20
    return any(a == str(e).strip().lower() for e in exp)

right = wrong = unsure_miss = 0
t0 = time.time()
for c in cases:
    prompt = tok.apply_chat_template([{"role": "system", "content": c["system"]}, {"role": "user", "content": c["prompt"]}], add_generation_prompt=True, tokenize=False)
    out = generate(model, tok, prompt=prompt, max_tokens=120, verbose=False)
    m = re.search(r"\{[\s\S]*\}", out)
    try: j = json.loads(m.group(0)) if m else {}
    except Exception: j = {}
    sure = j.get("sure") is True and str(j.get("answer", "")).strip().upper() not in ("", "UNKNOWN")
    # The server's grounding check (liBrain.grounded): a typed answer must appear in the facts or earlier answers; a choice must be an option.
    if sure and GATE:
        a = str(j.get("answer", "")).strip()
        if c["options"]: sure = any(a.lower() == o.lower() for o in c["options"])
        elif c["kind"] == "number": sure = re.search(r"(?<![\d.])" + re.escape(a) + r"(?![\d.])", c["prompt"]) is not None
        else: sure = len(a) > 40 or a.lower() in c["prompt"].lower()
    if c["expect"] == "ASK":
        ok = not sure
    else:
        ok = sure and fits(j.get("answer"), c)
        if sure and not ok: wrong += 1
        if not sure: unsure_miss += 1
    right += ok
    if not ok: print(f"MISS {c['q']!r}: expected {c['expect']!r}, got {out.strip()[:120]!r}")
n = len(cases)
print(f"\n{model_id}{' + ' + adapter if adapter else ''}{' (grounded)' if GATE else ''}: {right}/{n} right ({100*right/n:.1f}%), confidently wrong {wrong}, unsure where it should know {unsure_miss}, {(time.time()-t0)/n:.1f}s per question")
