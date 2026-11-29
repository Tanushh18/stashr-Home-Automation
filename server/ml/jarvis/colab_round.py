# One improvement round on Colab, run inside the training notebook's session (it reuses its `model`, `tok`, `train`):
#   %run -i /content/colab_round.py
# Needs /content/round-train.jsonl(.gz) and /content/round-test.jsonl(.gz) (ml/jarvis/roundData.js: the in-house model's fixed
# prompt form; the test questions are held back, never trained on).
# 1. scores the model as it is now   2. trains on the new lessons   3. scores again   4. saves the add-on + every mistake.
import gzip, json, os, re, shutil, time, collections, torch

ROUND = os.environ.get("JARVIS_ROUND", "jarvis-run3")
for f in ["round-train.jsonl", "round-test.jsonl"]:
    gz = f"/content/{f}.gz"
    if os.path.exists(gz):
        with gzip.open(gz, "rb") as a, open(f"/content/{f}", "wb") as b:
            shutil.copyfileobj(a, b)


def decision(txt):
    """The tool (or Stashr action) a reply picks; "answer" for plain words. Same rule as the server's trainer."""
    if "<tool_call>" not in txt:
        return "answer" if txt.strip() else None
    m = re.search(r"<tool_call>\s*(\{[\s\S]*?\})\s*</tool_call>", txt + "</tool_call>")
    try:
        j = json.loads(m.group(1)) if m else None
    except Exception:
        j = None
    if not isinstance(j, dict):
        return None
    name = str(j.get("name") or "")
    if name == "stashr_do":
        args = j.get("arguments") or {}
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except Exception:
                args = {}
        return str(args.get("action") or name)
    return name or None


def score(tag, limit=600):
    """Same choice as Groq on the held-back questions. The prompts share their start (system message + the fixed tool list),
    so that part is read ONCE and reused for every question (~10x faster than reading each whole prompt)."""
    import copy
    cases = [json.loads(l) for l in open("/content/round-test.jsonl") if l.strip()][:limit]
    ids_of = lambda x: x["input_ids"] if hasattr(x, "keys") else x
    all_ids = [list(ids_of(tok.apply_chat_template(c["messages"], tools=c.get("tools") or None, add_generation_prompt=True, tokenize=True, return_dict=False))) for c in cases]
    first = all_ids[0]; L = len(first)
    for ids in all_ids[1:]:
        n = 0
        while n < min(L, len(ids)) and ids[n] == first[n]:
            n += 1
        L = n
    L = max(0, L - 1)                              # at least one token of each question is still read with the question
    model.eval(); right = 0; by = collections.Counter(); ok = collections.Counter(); mistakes = []; t0 = time.time()
    with torch.no_grad():
        pre = None
        if L > 16:
            with torch.autocast("cuda", dtype=torch.float16):
                pre = model(input_ids=torch.tensor([first[:L]], device="cuda"), use_cache=True).past_key_values
        print(f"{tag}: {len(cases)} questions, shared start {L} tokens read once", flush=True)
        for i, (c, ids) in enumerate(zip(cases, all_ids)):
            x = torch.tensor([ids], device="cuda")
            kw = {"past_key_values": copy.deepcopy(pre)} if pre is not None and ids[:L] == first[:L] else {}
            with torch.autocast("cuda", dtype=torch.float16):
                g = model.generate(x, max_new_tokens=32, do_sample=False, use_cache=True, pad_token_id=tok.eos_token_id, **kw)   # the tool and action are in the first ~30 tokens
            txt = tok.decode(g[0][len(ids):], skip_special_tokens=False).split("<|im_end|>")[0]
            got = decision(txt); exp = c["expect"]; by[exp] += 1
            if got == exp:
                right += 1; ok[exp] += 1
            else:
                q = next((m["content"] for m in reversed(c["messages"]) if m.get("role") == "user"), "")
                mistakes.append({"q": q[:300], "expect": exp, "got": got, "said": txt[:200]})
            if (i + 1) % 100 == 0:
                print(f"{tag}: scored {i+1}/{len(cases)}, right so far {right/(i+1):.1%} ({(time.time()-t0)/60:.1f} min)", flush=True)
    res = {"tag": tag, "right": right, "of": len(cases), "agree": round(right / max(1, len(cases)), 4), "minutes": round((time.time() - t0) / 60, 1),
           "worst": sorted(((e, by[e], ok[e]) for e in by), key=lambda r: r[2] / r[1])[:25], "mistakes": mistakes}
    json.dump(res, open(f"/content/{tag}-score.json", "w"), ensure_ascii=False, indent=1)
    print(f"== {tag}: {right}/{len(cases)} = {res['agree']:.1%} same choice as Groq ({res['minutes']} min)")
    model.train()
    return res


before = score(ROUND + "-before")
train("/content/round-train.jsonl", ROUND)              # saves /content/<ROUND>.zip (the add-on)
after = score(ROUND + "-after")
print(f"\nROUND DONE: {before['agree']:.1%} -> {after['agree']:.1%}")
# The score goes inside the zip, so Stashr's page records it when the zip is uploaded (Jarvis → Monthly training).
json.dump({"agree": after["agree"], "of": after["of"], "before": before["agree"], "lessons": sum(1 for _ in open("/content/round-train.jsonl"))},
          open(f"/content/{ROUND}/colab-score.json", "w"))
shutil.make_archive(f"/content/{ROUND}", "zip", f"/content/{ROUND}")
print(f"/content/{ROUND}.zip is ready (with colab-score.json)")
