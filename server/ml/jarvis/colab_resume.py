# One Jarvis training round on Colab that SURVIVES a disconnect: it saves its progress to Google Drive every 200 lessons and,
# when run again (same Google account, any new runtime), continues from the last save instead of starting over.
#   1. Runtime → Change runtime type → T4 GPU.   2. !pip -q install -U transformers peft accelerate bitsandbytes
#   3. Upload to /content: colab_resume.py, round-train.jsonl.gz, round-test.jsonl.gz, adapter_model.safetensors, adapter_config.json
#      (the add-on to continue: the live model; never a new one).
#   4. %run -i /content/colab_resume.py      (asks once to allow Google Drive)
# At the end it scores on the held-back questions and makes /content/<ROUND>.zip with colab-score.json, for the server's drop route.
import gzip, json, os, re, shutil, time, random, collections, copy, torch
from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
from peft import PeftModel, prepare_model_for_kbit_training

ROUND = os.environ.get("JARVIS_ROUND", "jarvis-run3")
EVERY = int(os.environ.get("JARVIS_SAVE_EVERY", "200"))
try:
    from google.colab import drive
    drive.mount("/content/drive")
    CK = f"/content/drive/MyDrive/stashr-jarvis/{ROUND}"
except Exception as e:
    print("Google Drive not mounted, progress is saved only inside this runtime:", e)
    CK = f"/content/ck-{ROUND}"
os.makedirs(CK, exist_ok=True)

for f in ["round-train.jsonl", "round-test.jsonl"]:
    if os.path.exists(f"/content/{f}.gz") and not os.path.exists(f"/content/{f}"):
        with gzip.open(f"/content/{f}.gz", "rb") as a, open(f"/content/{f}", "wb") as b:
            shutil.copyfileobj(a, b)
    if not os.path.exists(f"/content/{f}") and os.path.exists(f"{CK}/{f}"):
        shutil.copy(f"{CK}/{f}", f"/content/{f}")
    shutil.copy(f"/content/{f}", f"{CK}/{f}")             # the data rides along with the save, for a resume

state = json.load(open(f"{CK}/state.json")) if os.path.exists(f"{CK}/state.json") else {"next": 0, "done": 0}
start_from = f"{CK}/adapter" if state["next"] > 0 else "/content"
if state["next"] == 0:
    assert os.path.exists("/content/adapter_model.safetensors"), "upload the live add-on (adapter_model.safetensors + adapter_config.json)"
    os.makedirs(f"{CK}/start", exist_ok=True)
    for n in ("adapter_model.safetensors", "adapter_config.json"):
        shutil.copy(f"/content/{n}", f"{CK}/start/{n}")

BASE = "Qwen/Qwen2.5-3B-Instruct"; MAX_LEN = 3072
tok = AutoTokenizer.from_pretrained(BASE)
bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16, bnb_4bit_use_double_quant=True)
model = AutoModelForCausalLM.from_pretrained(BASE, quantization_config=bnb, device_map={"": 0}, dtype=torch.float16)
model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
model = PeftModel.from_pretrained(model, start_from, is_trainable=True)      # always continues: never a new add-on
params = [p for p in model.parameters() if p.requires_grad]
opt = torch.optim.AdamW(params, lr=1e-4)
if state["next"] > 0 and os.path.exists(f"{CK}/opt.pt"):
    opt.load_state_dict(torch.load(f"{CK}/opt.pt"))
print(f"{ROUND}: continuing {'the saved progress at lesson ' + str(state['next']) if state['next'] else 'the uploaded live model'}", flush=True)
ids_of = lambda x: x["input_ids"] if hasattr(x, "keys") else x


def encode(ex):
    tools = ex.get("tools") or None
    prompt = ids_of(tok.apply_chat_template(ex["messages"][:-1], tools=tools, add_generation_prompt=True, tokenize=True, return_dict=False))
    full = ids_of(tok.apply_chat_template(ex["messages"], tools=tools, tokenize=True, return_dict=False))
    if len(full) > MAX_LEN or list(full[:len(prompt)]) != list(prompt) or len(full) - len(prompt) < 2:
        return None
    return torch.tensor([full], device="cuda"), torch.tensor([[-100] * len(prompt) + list(full[len(prompt):])], device="cuda")


def save(nxt):
    tmp = f"{CK}/adapter.tmp"; shutil.rmtree(tmp, ignore_errors=True)
    model.save_pretrained(tmp); torch.save(opt.state_dict(), f"{CK}/opt.pt")
    shutil.rmtree(f"{CK}/adapter", ignore_errors=True); os.rename(tmp, f"{CK}/adapter")
    state["next"] = nxt; json.dump(state, open(f"{CK}/state.json", "w"))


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
            try:
                a = json.loads(a)
            except Exception:
                a = {}
        return str(a.get("action") or "stashr_do")
    return j.get("name") or None


def score(tag):
    cases = [json.loads(l) for l in open("/content/round-test.jsonl") if l.strip()]
    all_ids = [list(ids_of(tok.apply_chat_template(c["messages"], tools=c.get("tools") or None, add_generation_prompt=True, tokenize=True, return_dict=False))) for c in cases]
    first = all_ids[0]; L = len(first)
    for ids in all_ids[1:]:
        n = 0
        while n < min(L, len(ids)) and ids[n] == first[n]:
            n += 1
        L = n
    L = max(0, L - 1)
    model.eval(); right = 0; by = collections.Counter(); ok = collections.Counter(); mistakes = []; t0 = time.time()
    with torch.no_grad():
        pre = None
        if L > 16:
            with torch.autocast("cuda", dtype=torch.float16):
                pre = model(input_ids=torch.tensor([first[:L]], device="cuda"), use_cache=True).past_key_values
        for i, (c, ids) in enumerate(zip(cases, all_ids)):
            kw = {"past_key_values": copy.deepcopy(pre)} if pre is not None and ids[:L] == first[:L] else {}
            with torch.autocast("cuda", dtype=torch.float16):
                g = model.generate(torch.tensor([ids], device="cuda"), max_new_tokens=32, do_sample=False, use_cache=True, pad_token_id=tok.eos_token_id, **kw)
            txt = tok.decode(g[0][len(ids):], skip_special_tokens=False).split("<|im_end|>")[0]
            got = decision(txt); exp = c["expect"]; by[exp] += 1
            if got == exp:
                right += 1; ok[exp] += 1
            else:
                q = next((m["content"] for m in reversed(c["messages"]) if m.get("role") == "user"), "")
                mistakes.append({"q": q[:300], "expect": exp, "got": got, "said": txt[:200]})
            if (i + 1) % 100 == 0:
                print(f"{tag}: scored {i+1}/{len(cases)}, right so far {right/(i+1):.1%}", flush=True)
    model.train()
    res = {"right": right, "of": len(cases), "agree": round(right / max(1, len(cases)), 4), "minutes": round((time.time() - t0) / 60, 1),
           "worst": sorted([[e, by[e], ok[e]] for e in by], key=lambda r: r[2] / r[1])[:25], "mistakes": mistakes}
    print(f"== {tag}: {right}/{len(cases)} = {res['agree']:.1%} same choice as Groq ({res['minutes']} min)", flush=True)
    return res


rows = [json.loads(l) for l in open("/content/round-train.jsonl") if l.strip()]
seen = set(); rows = [r for r in rows if not (json.dumps(r["messages"][1:]) in seen or seen.add(json.dumps(r["messages"][1:])))]
random.seed(7); random.shuffle(rows)                       # same order every time, so a resume skips exactly what was done
accum = 4; model.train(); t0 = time.time(); run = 0.0; n_run = 0; i0 = state["next"]
for i in range(i0, len(rows)):
    enc = encode(rows[i])
    if enc is not None:
        with torch.autocast("cuda", dtype=torch.float16):
            loss = model(input_ids=enc[0], labels=enc[1]).loss
        if torch.isfinite(loss):
            (loss / accum).backward(); state["done"] += 1; run += loss.item(); n_run += 1
            if state["done"] % accum == 0:
                torch.nn.utils.clip_grad_norm_(params, 1.0); opt.step(); opt.zero_grad()
        else:
            opt.zero_grad()
    if (i + 1) % EVERY == 0 or i + 1 == len(rows):
        opt.step(); opt.zero_grad(); save(i + 1)
        el = time.time() - t0
        print(f"{ROUND}: {i+1}/{len(rows)}  loss {run/max(1,n_run):.3f}  saved  ~{el/(i+1-i0)*(len(rows)-i-1)/60:.0f} min left", flush=True)
        run = 0.0; n_run = 0

after = score(ROUND + "-after")
out = f"/content/{ROUND}"; shutil.rmtree(out, ignore_errors=True); shutil.copytree(f"{CK}/adapter", out)
json.dump({"agree": after["agree"], "of": after["of"], "before": float(os.environ.get("JARVIS_BEFORE", "0.351")), "lessons": state["done"],
           "worst": after["worst"], "mistakes": after["mistakes"][:300]}, open(f"{out}/colab-score.json", "w"), ensure_ascii=False, indent=1)
shutil.make_archive(out, "zip", out); shutil.copy(f"{out}.zip", f"{CK}/{ROUND}.zip")
print(f"\nROUND DONE: before {os.environ.get('JARVIS_BEFORE', '0.351')} -> after {after['agree']:.1%}.  {out}.zip is ready (also in Drive)")
