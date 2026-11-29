"""
An MLX LoRA add-on (mlx_lm lora) -> the PEFT format the server's trainer uses (ml/qwen/train_server.py), so the add-on trained
on the Mac continues training on the server every night and is merged there into stashr-jarvis.
  python mlx_to_peft.py <mlx adapter dir> <out dir>

MLX keeps lora_a as (in, rank) and lora_b as (rank, out) and adds scale * x @ a @ b; PEFT keeps lora_A.weight (rank, in),
lora_B.weight (out, rank) and adds (alpha / rank) * B(A(x)). So the matrices are transposed and alpha = scale * rank.
The Mac trained on the 4-bit model; the add-on is applied to the full-precision model on the server (the usual QLoRA way).
"""
import json, os, re, sys
import mlx.core as mx
import numpy as np
from safetensors.numpy import save_file

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
cfg = json.load(open(os.path.join(src, "adapter_config.json")))
lp = cfg.get("lora_parameters", {})
rank, scale = int(lp.get("rank", 8)), float(lp.get("scale", 20.0))
w = mx.load(os.path.join(src, "adapters.safetensors"))

tensors, modules, layers = {}, set(), set()
for k, v in w.items():
    m = re.match(r"(?:model\.)?layers\.(\d+)\.(.+)\.lora_([ab])$", k)
    if not m:
        continue
    layer, mod, ab = int(m.group(1)), m.group(2), m.group(3)
    layers.add(layer); modules.add(mod.split(".")[-1])
    a = np.array(v.astype(mx.float32)).T                     # (in,r)->(r,in) or (r,out)->(out,r)
    name = f"base_model.model.model.layers.{layer}.{mod}.lora_{'A' if ab == 'a' else 'B'}.weight"
    tensors[name] = np.ascontiguousarray(a)
if not tensors:
    sys.exit("no LoRA weights found in " + src)
save_file(tensors, os.path.join(out, "adapter_model.safetensors"))
json.dump({
    "peft_type": "LORA", "task_type": "CAUSAL_LM", "base_model_name_or_path": "Qwen/Qwen2.5-3B-Instruct",
    "r": rank, "lora_alpha": scale * rank, "lora_dropout": 0.0, "bias": "none", "fan_in_fan_out": False,
    "target_modules": sorted(modules), "layers_to_transform": sorted(layers), "inference_mode": False
}, open(os.path.join(out, "adapter_config.json"), "w"), indent=1)
print(f"PEFT add-on: {len(tensors)} tensors, modules {sorted(modules)}, layers {min(layers)}-{max(layers)} -> {out}")
