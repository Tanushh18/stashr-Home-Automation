"""
Installs an add-on trained AND tested on Colab as the live in-house Jarvis model (no training or scoring on the server).
  python install_adapter.py <adapter dir> [--name stashr-jarvis] [--template-from qwen2.5:3b-instruct]
Steps: merge the add-on into Qwen2.5-3B-Instruct -> GGUF (llama.cpp's converter in ~/llamacpp-src) -> `ollama create`.
The previous Ollama model is kept as <name>-prev (undo: ollama cp <name>-prev <name>). Every add-on is kept for ever under
~/stashr-jarvis/rounds/ (a test score only decides what is live, it never removes a model); any of them can be installed again.
"""
import argparse, atexit, glob, json, os, re, shutil, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from install_progress import Progress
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
last_log = [""]


def log(*x):
    line = time.strftime("%F %T ") + " ".join(str(v) for v in x)
    last_log[0] = " ".join(str(v) for v in x)
    print(line, flush=True)
    open(LOG, "a").write(line + "\n")


# Every step is written to <work>/install.json, which the Jarvis page (Model status) shows live. However this process ends
# without finishing (a failed step, a crash, a kill), the running step is marked failed with the last log line.
P = Progress.open(os.path.join(a.work, "install.json"), os.path.basename(os.path.abspath(a.adapter)))
atexit.register(lambda: None if P.finished else (P.fail_running(last_log[0] or "the installer stopped before it finished"), P.finish(False, last_log[0])))
gb = lambda path: f"{os.path.getsize(path) / 1e9:.1f} GB"


lc = sorted(glob.glob(os.path.expanduser("~/llamacpp-src/*/vendor/llama.cpp")))
if not lc:
    last_log[0] = "llama.cpp converter missing (ml/qwen/setup-vm.sh)"
    sys.exit(last_log[0])
merged, gguf, mf = os.path.join(a.work, "merged"), os.path.join(a.work, "model.gguf"), os.path.join(a.work, "Modelfile")
shutil.rmtree(merged, ignore_errors=True)
P.start("merge")
tok = AutoTokenizer.from_pretrained(a.base)
model = AutoModelForCausalLM.from_pretrained(a.base, dtype=torch.float16)
model = PeftModel.from_pretrained(model, a.adapter).merge_and_unload()
model.save_pretrained(merged, safe_serialization=True); tok.save_pretrained(merged)
del model
P.done("merge", f"merged copy {sum(os.path.getsize(os.path.join(merged, f)) for f in os.listdir(merged)) / 1e9:.1f} GB")
P.start("convert")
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
P.done("convert", gb(gguf + ".f16") if os.path.exists(qbin) else gb(gguf) + " (8-bit: llama-quantize is not built)")
if os.path.exists(qbin):
    P.start("quantize", quant)
    r = subprocess.run([qbin, gguf + ".f16", gguf, quant, str(max(1, (os.cpu_count() or 2) - 1))], capture_output=True, text=True,
                       env={**os.environ, "LD_LIBRARY_PATH": os.path.dirname(qbin)})
    os.remove(gguf + ".f16")
    if r.returncode:
        log("quantize failed:", r.stderr[-400:]); sys.exit(1)
    P.done("quantize", f"{quant}, {gb(gguf)}")
else:
    P.skip("quantize", "llama-quantize is not built on this server, so the 8-bit file is used (answers about 2x slower)")
P.start("template")
shown = subprocess.run(["ollama", "show", a.template_from, "--modelfile"], capture_output=True, text=True).stdout
if "TEMPLATE" not in shown:
    log("could not read the template of", a.template_from); sys.exit(1)
open(mf, "w").write(re.sub(r"^FROM .*$", "FROM ./model.gguf", shown, count=1, flags=re.M))
P.done("template", a.template_from)
P.start("backup")
kept = subprocess.run(["ollama", "cp", a.name, a.name + "-prev"], capture_output=True)       # keep the old one for an undo
P.done("backup", f"{a.name}-prev" if kept.returncode == 0 else f"nothing to keep: {a.name} was not installed yet")
P.start("create")
r = subprocess.run(["ollama", "create", a.name, "-f", "Modelfile"], cwd=a.work, capture_output=True, text=True)
os.remove(gguf)
if r.returncode:
    log("ollama create failed:", r.stderr[-400:]); sys.exit(1)
P.done("create", a.name)
P.start("keep")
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
    P.done("keep", "the previous add-on was moved to rounds/replaced-…; nothing is deleted")
else:
    P.skip("keep", "this add-on is already the live one")
# Read the fixed prompt once, so the first real question is fast (the same as utils/jarvisLLM.js warm).
P.start("warm")
subprocess.run(["node", "-e", 'require("dotenv").config({path:"config.env",quiet:true});require("./utils/jarvisLLM").warm().then(()=>process.exit(0))'],
               cwd=os.path.expanduser("~/stashr/server"), capture_output=True, timeout=300)
meta = os.path.join(a.adapter, "colab-score.json")
P.done("warm", "")
log(f"{a.name} installed from {a.adapter}" + (f" (Colab score: {json.load(open(meta)).get('agree')})" if os.path.exists(meta) else ""))
P.finish(True, f"{a.name} installed")
