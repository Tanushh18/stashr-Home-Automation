"""
Trains the LinkedIn suggestion model ON THE SERVER (Oracle VM: 1 CPU core, 6 GB): Qwen2.5-0.5B-Instruct with a LoRA adapter.

Every night (stashr-qwen-train.timer) it trains for a time budget and picks up where the last night stopped, your newest answers
first, then the older examples again (replay). Then it scores the model on the held-out questions and replaces the live Ollama
model (stashr-qwen) only when it scores at least as well. The 1.5B model cannot train in 6 GB; 0.5B can (about 3 GB) and is
also about 3x faster to answer on one core.

  python train_server.py --data ~/stashr-qwen/data --work ~/stashr-qwen --minutes 150
  (data: node ~/stashr/server/ml/qwen/buildData.js ~/stashr-qwen/data --server ~/stashr/li-train.json)
"""
import argparse, hashlib, json, os, random, re, shutil, subprocess, sys, time

ap = argparse.ArgumentParser()
ap.add_argument("--data", required=True)
ap.add_argument("--work", required=True)
ap.add_argument("--base", default="Qwen/Qwen2.5-0.5B-Instruct")
ap.add_argument("--minutes", type=float, default=150, help="total time, training + scoring")
ap.add_argument("--eval-minutes", type=float, default=20, help="kept back for scoring")
ap.add_argument("--lr", type=float, default=2e-4)
ap.add_argument("--max-len", type=int, default=1200)
ap.add_argument("--threads", type=int, default=int(os.environ.get("THREADS", "1")))
ap.add_argument("--eval-limit", type=int, default=0, help="score only this many questions (tests)")
ap.add_argument("--no-deploy", action="store_true", help="never touch Ollama (tests)")
ap.add_argument("--name", default="stashr-qwen", help="the Ollama model this run replaces")
ap.add_argument("--template-from", default="", help="copy the chat template (with tool calling) of this Ollama model, e.g. qwen2.5:3b-instruct")
ap.add_argument("--score", choices=["linkedin", "jarvis"], default="linkedin",
                help="linkedin: right - 2 x confidently wrong on the form questions; jarvis: how often it picks the same tool as the cloud")
a = ap.parse_args()

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import LoraConfig, PeftModel, get_peft_model

T0 = time.time()
torch.set_num_threads(a.threads)
torch.manual_seed(0)
os.makedirs(a.work, exist_ok=True)
ADAPTER = os.path.join(a.work, "adapter")
STATE = os.path.join(a.work, "state.json")
LOG = os.path.join(a.work, "train.log")


def log(*x):
    line = time.strftime("%F %T ") + " ".join(str(v) for v in x)
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def left():
    return a.minutes * 60 - (time.time() - T0)


state = json.load(open(STATE)) if os.path.exists(STATE) else {"steps": 0, "seen": [], "live": None}
tok = AutoTokenizer.from_pretrained(a.base)
model = AutoModelForCausalLM.from_pretrained(a.base, torch_dtype=torch.float32)
if os.path.exists(os.path.join(ADAPTER, "adapter_config.json")):
    model = PeftModel.from_pretrained(model, ADAPTER, is_trainable=True)
    log(f"resuming the adapter ({state['steps']} steps so far)")
else:
    model = get_peft_model(model, LoraConfig(r=8, lora_alpha=16, lora_dropout=0.05, task_type="CAUSAL_LM",
                                             target_modules=["q_proj", "k_proj", "v_proj", "o_proj"]))
    log("new adapter")
model.gradient_checkpointing_enable()
model.enable_input_require_grads()
opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=a.lr)


def key(ex):
    return hashlib.sha1(json.dumps(ex["messages"][1:], sort_keys=True).encode()).hexdigest()[:16]


rows = [json.loads(l) for l in open(os.path.join(a.data, "train.jsonl")) if l.strip()]
seen = set(state["seen"])
new = [r for r in rows if key(r) not in seen]
old = [r for r in rows if key(r) in seen]
random.seed(state["steps"])
random.shuffle(new); random.shuffle(old)
order = new + old                     # what you taught it lately comes first, the rest is replayed
log(f"{len(rows)} examples ({len(new)} new); {left() / 60:.0f} min available")


def encode(ex):
    tools = ex.get("tools") or None
    prompt = tok.apply_chat_template(ex["messages"][:-1], tools=tools, add_generation_prompt=True, tokenize=False)
    if ex["messages"][-1].get("tool_calls"):          # a tool call: the template writes it the way Qwen (and Ollama) read it
        whole = tok.apply_chat_template(ex["messages"], tools=tools, tokenize=False)
        full = whole if whole.startswith(prompt) else prompt + whole[len(prompt):]
    else:
        full = prompt + ex["messages"][-1]["content"] + "<|im_end|>\n"
    p = tok(prompt, add_special_tokens=False)["input_ids"]
    f = tok(full, add_special_tokens=False)["input_ids"][: a.max_len]
    labels = [-100] * min(len(p), len(f)) + f[len(p):]
    return torch.tensor([f]), torch.tensor([labels[: len(f)]])


# ---- train until the time is used (scoring keeps its share) ----
model.train()
trained = 0
loss_sum = 0.0
for ex in order:
    if left() < a.eval_minutes * 60:
        break
    ids, labels = encode(ex)
    if (labels != -100).sum() == 0:
        continue
    # Scores (logits) over the 150k-word vocabulary only where an answer token is predicted: the full-length logits of a long
    # Jarvis prompt (tools + conversation) need several GB and ran the 3B model out of memory.
    target = (labels[0, 1:] != -100).nonzero().flatten()
    out = model(input_ids=ids, logits_to_keep=target)
    loss = torch.nn.functional.cross_entropy(out.logits[0].float(), labels[0, 1:][target])
    loss.backward()
    opt.step(); opt.zero_grad()
    trained += 1; state["steps"] += 1; loss_sum += loss.item()
    seen.add(key(ex))
    if trained % 10 == 0:
        log(f"step {state['steps']}: loss {loss_sum / 10:.3f}"); loss_sum = 0.0
        model.save_pretrained(ADAPTER); state["seen"] = sorted(seen); json.dump(state, open(STATE, "w"))
model.save_pretrained(ADAPTER)
state["seen"] = sorted(seen)
json.dump(state, open(STATE, "w"))
log(f"trained {trained} steps tonight ({state['steps']} in all)")

# ---- score on the held-out questions (the same rules as evaluate.py --gate) ----
model.eval()
cases = [json.loads(l) for l in open(os.path.join(a.data, "test-cases.jsonl")) if l.strip()]
if a.eval_limit:
    cases = cases[: a.eval_limit]


def fits(ans, c):
    s = str(ans).strip().lower()
    if c["kind"] == "number":
        m = re.search(r"-?\d+(?:\.\d+)?", s.replace(",", ""))
        s = m.group(0) if m else s
    if isinstance(c["expect"], str) and c["expect"].startswith("NOT:"):
        return len(s) > 20
    exp = c["expect"] if isinstance(c["expect"], list) else [c["expect"]]
    return any(s == str(e).strip().lower() for e in exp)


right = wrong = 0
mistakes = []


def decision(txt):
    """Jarvis: the tool a reply calls (Qwen writes <tool_call>{"name": ...}</tool_call>), "answer" for plain words, None if empty."""
    if "<tool_call>" not in txt:
        return "answer" if txt.strip() else None
    m = re.search(r"<tool_call>\s*(\{[\s\S]*?\})\s*</tool_call>", txt + "</tool_call>")
    try:
        j = json.loads(m.group(0)) if m else None
    except Exception:
        j = None
    if not isinstance(j, dict):
        return None
    name = str(j.get("name") or "").strip()
    if name == "stashr_do":            # Stashr actions are scored by WHICH action (the big set's test cases name the action)
        args = j.get("arguments") or {}
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except Exception:
                args = {}
        return str((args or {}).get("action") or "") or name
    return name or None


with torch.no_grad():
    for c in cases:
        if a.score == "jarvis":
            prompt = tok.apply_chat_template(c["messages"], tools=c.get("tools") or None, add_generation_prompt=True, tokenize=False)
        else:
            prompt = tok.apply_chat_template([{"role": "system", "content": c["system"]}, {"role": "user", "content": c["prompt"]}], add_generation_prompt=True, tokenize=False)
        ids = tok(prompt, return_tensors="pt", add_special_tokens=False)["input_ids"]
        gen = model.generate(ids, max_new_tokens=60, do_sample=False, pad_token_id=tok.eos_token_id)
        txt = tok.decode(gen[0][ids.shape[1]:], skip_special_tokens=False).split("<|im_end|>")[0]
        if a.score == "jarvis":
            got = decision(txt)
            right += int(got == c["expect"])
            if got != c["expect"]:            # every mistake is kept, to make the next lessons about exactly these
                q = next((m["content"] for m in reversed(c["messages"]) if m.get("role") == "user"), "")
                mistakes.append({"q": q[:300], "expect": c["expect"], "got": got, "said": txt[:300]})
            continue
        m = re.search(r"\{[\s\S]*\}", txt)
        try:
            j = json.loads(m.group(0)) if m else {}
        except Exception:
            j = {}
        ans = str(j.get("answer", "")).strip()
        sure = j.get("sure") is True and ans.upper() not in ("", "UNKNOWN")
        if sure:                                       # grounding: a choice is an option, a typed answer is in the prompt
            if c["options"]:
                sure = any(ans.lower() == o.lower() for o in c["options"])
            elif c["kind"] == "number":
                sure = re.search(r"(?<![\d.])" + re.escape(ans) + r"(?![\d.])", c["prompt"]) is not None
            else:
                sure = len(ans) > 40 or ans.lower() in c["prompt"].lower()
        if c["expect"] == "ASK":
            ok = not sure
        else:
            ok = sure and fits(ans, c)
            wrong += int(sure and not ok)
        right += int(ok)
points = right - 2 * wrong
agree = right / len(cases) if cases else 0.0
if a.score == "jarvis":
    with open(os.path.join(a.work, "eval-mistakes.jsonl"), "w") as f:
        for m in mistakes:
            f.write(json.dumps(m, ensure_ascii=False) + "\n")
log(f"score: {right}/{len(cases)} right, {wrong} confidently wrong -> {points} points, agree {agree:.2f} (live: {state['live']})")

# ---- promote only when at least as good ----
if a.no_deploy:
    log("--no-deploy: Ollama not touched"); sys.exit(0)
# Jarvis's held-out set grows every night, so it compares the share it got right; LinkedIn's set is fixed, so the points.
worse = state["live"] is not None and ((agree < state["live"].get("agree", 0)) if a.score == "jarvis" else (points < state["live"]["points"]))
if worse:
    log("not better than the live model: it stays"); sys.exit(0)
merged = os.path.join(a.work, "merged")
shutil.rmtree(merged, ignore_errors=True)
# bf16 on disk: half the size of float32 (~6 GB instead of ~12 GB for 3B); the GGUF is q8_0 either way.
model.merge_and_unload().to(torch.bfloat16).save_pretrained(merged, safe_serialization=True)
tok.save_pretrained(merged)
here = os.path.dirname(os.path.abspath(__file__))
# Ollama 0.40+ no longer imports Qwen safetensors (nor LoRA adapters): the merged model becomes a GGUF file with llama.cpp's
# converter (~/llamacpp-src, set up by setup-vm.sh), which Ollama loads as it is.
import glob
lc = sorted(glob.glob(os.path.expanduser("~/llamacpp-src/*/vendor/llama.cpp")))
if not lc:
    log("llama.cpp converter missing (run setup-vm.sh)"); shutil.rmtree(merged, ignore_errors=True); sys.exit(1)
gguf = os.path.join(a.work, "model.gguf")
r = subprocess.run([sys.executable, os.path.join(lc[-1], "convert_hf_to_gguf.py"), merged, "--outfile", gguf, "--outtype", "q8_0"],
                   env={**os.environ, "PYTHONPATH": os.path.join(lc[-1], "gguf-py")}, capture_output=True, text=True)
shutil.rmtree(merged, ignore_errors=True)
if r.returncode != 0:
    log("GGUF conversion failed:", r.stderr[-400:]); sys.exit(1)
mf = os.path.join(a.work, "Modelfile")
if a.template_from:                  # Jarvis: the base model's own template, which knows tool calling
    shown = subprocess.run(["ollama", "show", a.template_from, "--modelfile"], capture_output=True, text=True).stdout
    if "TEMPLATE" not in shown:
        log("could not read the template of", a.template_from); sys.exit(1)
    open(mf, "w").write(re.sub(r"^FROM .*$", "FROM ./model.gguf", shown, count=1, flags=re.M))
else:
    text = open(os.path.join(here, "Modelfile")).read()          # read first: open(mf, "w") empties the file
    open(mf, "w").write(re.sub(r"^FROM .*$", "FROM ./model.gguf", text, flags=re.M))
r = subprocess.run(["ollama", "create", a.name, "-f", "Modelfile"], cwd=a.work, capture_output=True, text=True)
if os.path.exists(gguf):
    os.remove(gguf)
if r.returncode != 0:
    log("ollama create failed:", r.stderr[-400:]); sys.exit(1)
state["live"] = {"points": points, "right": right, "wrong": wrong, "of": len(cases), "agree": round(agree, 3), "steps": state["steps"], "at": time.strftime("%F %T")}
json.dump(state, open(STATE, "w"))
log(f"{a.name} replaced ({points} points, agree {agree:.2f})")
