"""
Installs an add-on trained AND tested on Colab as the live in-house Jarvis model (no training or scoring on the server).
  python install_adapter.py <adapter dir> [--name stashr-jarvis] [--template-from qwen2.5:3b-instruct]
Steps: merge the add-on into Qwen2.5-3B-Instruct -> GGUF (llama.cpp's converter in ~/llamacpp-src) -> `ollama create`.
The previous Ollama model is kept as <name>-prev (undo: ollama cp <name>-prev <name>). Every add-on is kept for ever under
~/stashr-jarvis/rounds/ (a test score only decides what is live, it never removes a model); any of them can be installed again.
"""
import argparse, glob, json, os, re, shutil, subprocess, sys, time
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import PeftModel

ap = argparse.ArgumentParser()
ap.add_argument("adapter")
ap.add_argument("--name", default="stashr-jarvis")
ap.add_argument("--template-from", default="qwen2.5:3b-instruct")
ap.add_argument("--base", default="Qwen/Qwen2.5-3B-Instruct")
ap.add_argument("--work", default=os.path.expanduser("~/stashr-jarvis"))
a = ap.parse_args()
LOG = os.path.join(a.work, "train.log")


def log(*x):
    line = time.strftime("%F %T ") + " ".join(str(v) for v in x)
    print(line, flush=True)
    open(LOG, "a").write(line + "\n")


lc = sorted(glob.glob(os.path.expanduser("~/llamacpp-src/*/vendor/llama.cpp")))
if not lc:
    sys.exit("llama.cpp converter missing (ml/qwen/setup-vm.sh)")
merged, gguf, mf = os.path.join(a.work, "merged"), os.path.join(a.work, "model.gguf"), os.path.join(a.work, "Modelfile")
shutil.rmtree(merged, ignore_errors=True)
tok = AutoTokenizer.from_pretrained(a.base)
model = AutoModelForCausalLM.from_pretrained(a.base, dtype=torch.float16)
model = PeftModel.from_pretrained(model, a.adapter).merge_and_unload()
model.save_pretrained(merged, safe_serialization=True); tok.save_pretrained(merged)
del model
# 16-bit GGUF first, then 4-bit (Q4_0: the format llama.cpp runs fastest on ARM CPUs) with llama.cpp's own quantize tool,
# built once on the server (build/bin/llama-quantize). Without the tool: 8-bit, which works but answers about 2x slower.
qbin = os.path.join(lc[-1], "build", "bin", "llama-quantize")
quant = os.environ.get("JARVIS_QUANT", "Q4_0")
r = subprocess.run([sys.executable, os.path.join(lc[-1], "convert_hf_to_gguf.py"), merged, "--outfile", gguf + ".f16" if os.path.exists(qbin) else gguf,
                    "--outtype", "f16" if os.path.exists(qbin) else "q8_0"],
                   env={**os.environ, "PYTHONPATH": os.path.join(lc[-1], "gguf-py")}, capture_output=True, text=True)
shutil.rmtree(merged, ignore_errors=True)
if r.returncode:
    log("GGUF conversion failed:", r.stderr[-400:]); sys.exit(1)
if os.path.exists(qbin):
    r = subprocess.run([qbin, gguf + ".f16", gguf, quant, str(max(1, (os.cpu_count() or 2) - 1))], capture_output=True, text=True,
                       env={**os.environ, "LD_LIBRARY_PATH": os.path.dirname(qbin)})
    os.remove(gguf + ".f16")
    if r.returncode:
        log("quantize failed:", r.stderr[-400:]); sys.exit(1)
shown = subprocess.run(["ollama", "show", a.template_from, "--modelfile"], capture_output=True, text=True).stdout
if "TEMPLATE" not in shown:
    log("could not read the template of", a.template_from); sys.exit(1)
open(mf, "w").write(re.sub(r"^FROM .*$", "FROM ./model.gguf", shown, count=1, flags=re.M))
subprocess.run(["ollama", "cp", a.name, a.name + "-prev"], capture_output=True)       # keep the old one for an undo
r = subprocess.run(["ollama", "create", a.name, "-f", "Modelfile"], cwd=a.work, capture_output=True, text=True)
os.remove(gguf)
if r.returncode:
    log("ollama create failed:", r.stderr[-400:]); sys.exit(1)
# The nightly run (ml/qwen/nightly.sh) continues from this add-on with the newest conversations.
live = os.path.join(a.work, "adapter")
if os.path.abspath(a.adapter) != os.path.abspath(live):
    # Never delete a model: the add-on that was live (and may have learned at night) is kept under rounds/.
    if os.path.isdir(live):
        shutil.move(live, os.path.join(a.work, "rounds", "replaced-" + time.strftime("%Y%m%d-%H%M%S")))
    os.makedirs(live)
    for f in ("adapter_model.safetensors", "adapter_config.json"):
        shutil.copy(os.path.join(a.adapter, f), live)
    st_path = os.path.join(a.work, "state.json")
    st = json.load(open(st_path)) if os.path.exists(st_path) else {}
    st.update({"steps": 0, "seen": [], "live": None, "base_round": os.path.basename(os.path.abspath(a.adapter))})
    json.dump(st, open(st_path, "w"))
    open(os.path.join(a.work, "base.txt"), "w").write(a.base)
# Read the fixed prompt once, so the first real question is fast (the same as utils/jarvisLLM.js warm).
subprocess.run(["node", "-e", 'require("dotenv").config({path:"config.env",quiet:true});require("./utils/jarvisLLM").warm().then(()=>process.exit(0))'],
               cwd=os.path.expanduser("~/stashr/server"), capture_output=True, timeout=300)
meta = os.path.join(a.adapter, "colab-score.json")
log(f"{a.name} installed from {a.adapter}" + (f" (Colab score: {json.load(open(meta)).get('agree')})" if os.path.exists(meta) else ""))
