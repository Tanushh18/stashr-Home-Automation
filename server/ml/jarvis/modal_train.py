"""
One Jarvis training round on Modal's A100 GPU (much faster than Colab's free T4):
  modal run ml/jarvis/modal_train.py --adapter <dir with adapter_model.safetensors + adapter_config.json> \
      --train a.jsonl.gz [--train b.jsonl.gz ...] --test round-test.jsonl.gz --out <dir>
It ALWAYS continues the given add-on (the live/latest model), never starts a new one; scores it on the held-back questions
before and after (same choice as Groq: the same tool / Stashr action, or a plain answer), and writes the trained add-on with
colab-score.json into --out. Full 16-bit model (the A100 has the memory), batches of similar-length lessons.
"""
import io, json, os, sys, time
import modal

app = modal.App("stashr-jarvis-train")
image = (modal.Image.debian_slim(python_version="3.11")
         .pip_install("torch==2.5.1", "transformers==4.57.1", "peft==0.17.1", "accelerate==1.10.1", "safetensors", "huggingface_hub"))
hf_cache = modal.Volume.from_name("stashr-hf-cache", create_if_missing=True)


@app.function(image=image, gpu=os.environ.get("JARVIS_GPU", "A100"), timeout=4 * 3600, volumes={"/root/.cache/huggingface": hf_cache})
def train_round(adapter_files: dict, train_gz: list, test_gz: bytes, epochs: int = 1, lr: float = 1e-4, batch: int = 4, accum: int = 2) -> dict:
    import gzip, re, random, collections, copy, torch
    from transformers import AutoTokenizer, AutoModelForCausalLM
    from peft import PeftModel

    BASE = "Qwen/Qwen2.5-3B-Instruct"; MAX_LEN = 3072
    os.makedirs("/tmp/adapter", exist_ok=True)
    for name, data in adapter_files.items():
        open(f"/tmp/adapter/{name}", "wb").write(data)
    rows = [json.loads(l) for gz in train_gz for l in gzip.decompress(gz).decode().splitlines() if l.strip()]
    cases = [json.loads(l) for l in gzip.decompress(test_gz).decode().splitlines() if l.strip()]
    seen = set(); rows = [r for r in rows if not (json.dumps(r["messages"][1:]) in seen or seen.add(json.dumps(r["messages"][1:])))]

    tok = AutoTokenizer.from_pretrained(BASE)
    model = AutoModelForCausalLM.from_pretrained(BASE, dtype=torch.bfloat16, device_map={"": 0}, attn_implementation="sdpa")
    model = PeftModel.from_pretrained(model, "/tmp/adapter", is_trainable=True)      # continue the given model, never a new one
    model.gradient_checkpointing_enable(); model.enable_input_require_grads()
    ids_of = lambda x: x["input_ids"] if hasattr(x, "keys") else x

    def decision(txt):
        if "<tool_call>" not in txt:
            return "answer" if txt.strip() else None
        m = re.search(r"<tool_call>\s*(\{[\s\S]*?\})\s*</tool_call>", txt + "</tool_call>")
        try:
            j = json.loads(m.group(1)) if m else None
        except Exception:
            j = None
        if not isinstance(j, dict):
            return None
        if j.get("name") == "stashr_do":
            a = j.get("arguments") or {}
            if isinstance(a, str):
                try: a = json.loads(a)
                except Exception: a = {}
            return str(a.get("action") or "stashr_do")
        return j.get("name") or None

    def score(tag):
        model.eval(); right = 0; mistakes = []; by = collections.Counter(); ok = collections.Counter(); t0 = time.time()
        all_ids = [list(ids_of(tok.apply_chat_template(c["messages"], tools=c.get("tools") or None, add_generation_prompt=True, tokenize=True, return_dict=False))) for c in cases]
        first = all_ids[0]; L = len(first)
        for ids in all_ids[1:]:
            n = 0
            while n < min(L, len(ids)) and ids[n] == first[n]:
                n += 1
            L = n
        L = max(0, L - 1)
        with torch.no_grad():
            pre = model(input_ids=torch.tensor([first[:L]], device="cuda"), use_cache=True).past_key_values if L > 16 else None
            for c, ids in zip(cases, all_ids):
                kw = {"past_key_values": copy.deepcopy(pre)} if pre is not None and ids[:L] == first[:L] else {}
                g = model.generate(torch.tensor([ids], device="cuda"), max_new_tokens=32, do_sample=False, use_cache=True, pad_token_id=tok.eos_token_id, **kw)
                got = decision(tok.decode(g[0][len(ids):], skip_special_tokens=False).split("<|im_end|>")[0]); exp = c["expect"]; by[exp] += 1
                if got == exp: right += 1; ok[exp] += 1
                else: mistakes.append({"q": next((m["content"] for m in reversed(c["messages"]) if m.get("role") == "user"), "")[-200:], "expect": exp, "got": got})
        model.train()
        res = {"tag": tag, "right": right, "of": len(cases), "agree": round(right / max(1, len(cases)), 4), "minutes": round((time.time() - t0) / 60, 1),
               "worst": sorted([[e, by[e], ok[e]] for e in by], key=lambda r: r[2] / r[1])[:25], "mistakes": mistakes[:300]}
        print(f"== {tag}: {right}/{len(cases)} = {res['agree']:.1%} same choice as Groq ({res['minutes']} min)", flush=True)
        return res

    def encode(ex):
        tools = ex.get("tools") or None
        prompt = ids_of(tok.apply_chat_template(ex["messages"][:-1], tools=tools, add_generation_prompt=True, tokenize=True, return_dict=False))
        full = ids_of(tok.apply_chat_template(ex["messages"], tools=tools, tokenize=True, return_dict=False))
        if len(full) > MAX_LEN or list(full[:len(prompt)]) != list(prompt) or len(full) - len(prompt) < 2:
            return None
        return list(full), [-100] * len(prompt) + list(full[len(prompt):])

    before = score("before")
    enc = [e for e in (encode(r) for r in rows) if e]
    print(f"training on {len(enc)} lessons (of {len(rows)}), {epochs} epoch(s)", flush=True)
    params = [p for p in model.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(params, lr=lr)
    model.train(); step = 0; t0 = time.time()
    for ep in range(epochs):
        random.seed(7 + ep)
        order = sorted(enc, key=lambda e: len(e[0]))                     # similar lengths together: little padding
        batches = [order[i:i + batch] for i in range(0, len(order), batch)]; random.shuffle(batches)
        run = 0.0
        for bi, b in enumerate(batches):
            n = max(len(e[0]) for e in b)
            ids = torch.tensor([e[0] + [tok.pad_token_id] * (n - len(e[0])) for e in b], device="cuda")
            lab = torch.tensor([e[1] + [-100] * (n - len(e[1])) for e in b], device="cuda")
            att = torch.tensor([[1] * len(e[0]) + [0] * (n - len(e[0])) for e in b], device="cuda")
            loss = model(input_ids=ids, attention_mask=att, labels=lab).loss
            if not torch.isfinite(loss):
                opt.zero_grad(); continue
            (loss / accum).backward(); run += loss.item()
            if (bi + 1) % accum == 0:
                torch.nn.utils.clip_grad_norm_(params, 1.0); opt.step(); opt.zero_grad(); step += 1
            if (bi + 1) % 50 == 0:
                el = time.time() - t0
                print(f"epoch {ep+1}: {bi+1}/{len(batches)} batches, loss {run/50:.3f}, {el/60:.0f} min", flush=True); run = 0.0
        opt.step(); opt.zero_grad()
    after = score("after")
    model.save_pretrained("/tmp/out")
    out = {n: open(f"/tmp/out/{n}", "rb").read() for n in os.listdir("/tmp/out") if n.startswith("adapter_")}
    meta = {"agree": after["agree"], "of": after["of"], "before": before["agree"], "lessons": len(enc), "trained_minutes": round((time.time() - t0) / 60, 1),
            "worst": after["worst"], "mistakes": after["mistakes"]}
    out["colab-score.json"] = json.dumps(meta, ensure_ascii=False, indent=1).encode()
    return out


@app.local_entrypoint()
def main(adapter: str, train: str, test: str, out: str, epochs: int = 1):
    files = {n: open(os.path.join(adapter, n), "rb").read() for n in ("adapter_model.safetensors", "adapter_config.json")}
    train_gz = [open(p, "rb").read() for p in train.split(",")]
    result = train_round.remote(files, train_gz, open(test, "rb").read(), epochs=epochs)
    os.makedirs(out, exist_ok=True)
    for name, data in result.items():
        open(os.path.join(out, name), "wb").write(data)
    s = json.loads(result["colab-score.json"])
    print(f"\nDONE: before {s['before']:.1%} -> after {s['agree']:.1%} on {s['of']} held-back questions; {s['lessons']} lessons; saved to {out}")
