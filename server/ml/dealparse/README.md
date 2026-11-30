# Deal-post model

Reads a Telegram deal post and returns the **product title, price and MRP**, so Deal Radar's cards get a clean heading.
It runs inside this Node server (no Python, no GPU) and **learns every day**: it crawls this year's posts from public
deal channels, asks Groq for the right answer on the most informative ones, retrains, and the Stashr page
**Deal model** (`/deal-model`) shows how much better it got.

```
t.me/s/<channel> ──crawl──► posts ──Groq labels──► labels ──train──► model ──► POST /deal-ml/parse ──► Deal Radar
 (utils/dealml/telegramCrawl.js)  (labeler.js)            (trainer.js)  (model.js)    (router/dealMl.js)
                                         ▲                                                  │
                                         └──── Deal Radar sends its own parser's answer ◄───┘  (live comparison on the page)
```

## The model (`utils/dealml/model.js`)
Hashed-feature logistic regression trained online with AdaGrad; five small heads:

| head | question | one example per |
|---|---|---|
| `line` | which line is the product name | candidate line |
| `keep` | does this token of the name line belong to the name (drops "at ₹199", "LOOT :", "60% Off :") | token |
| `price` | is this number the selling price | number in the post |
| `mrp` | is this number the MRP / old price | number in the post |
| `deal` | is the post one product deal (not a round-up, ad or cashback offer) | post |

`predict(text)` returns `{ isDeal, title, price, mrp, confidence: { title, price, mrp, deal } }`. Weights are stored sparse
(gzip JSON) in MongoDB (`dealml_model`); `ml/dealparse/seed-model.json.gz` is the starting point, so the API answers from the first minute.

**The seed was trained on rule-parser labels** (19.7k Diya Deals posts, 13 Oct – 30 Nov 2026), so at first it mostly
imitates Deal Radar's rules. Its score against Groq's answers is what the page reports; it improves as Groq labels arrive.

## The daily routine (`utils/dealml/runner.js`, one server at a time via a lease)
* **crawl** – each channel's web preview, newest first, then back to 1 January (resumable). Keeps up to `DEAL_ML_PER_TEMPLATE`
  (25) posts per layout plus the last 3 days, so the data is varied and the database stays small. Channels with the
  preview switched off (e.g. `tech24deals`, or channels without a public username) cannot be read this way; the page says so.
* **label** – Groq (`GROQ_API_KEY`, `_2`…, `GROQ_API_KEYS`; models `DEAL_ML_GROQ_MODELS`) answers 8 posts per call, **one call per key at the
  same time (up to 4), so more keys label faster**. Order: live posts from Deal Radar, then the newest crawled posts, then those whose
  layout the model has seen least / it is least sure of, within `labelPerDay` (default 2000). An answer is trusted only if its title words and numbers are in the post.
* **train** – continuously: after `DEAL_ML_MIN_NEW_LABELS` (40) new labels, at most every `DEAL_ML_TRAIN_GAP_MS` (5 min), or once a day. Trains a **copy** and scores it on the hold-out
  (posts held out by id hash, never trained on) against the current model and a naive reader. **A model that scores more
  than 2 points worse is not deployed.** Every run is logged and shown on the page.

## The live path (Deal Radar `DEAL_ML_MODE=groq`)
Deal Radar → `POST /deal-ml/parse` (mode `groq`) → Stashr sends the **original text** to Groq (`utils/dealml/liveGroq.js`) → the corrected
title / price / MRP go back and are what Deal Radar publishes (only words and numbers that are in the post are accepted). The same answer
is stored as a training label, so the in-house model learns from every live post without a second Groq call.
* one Groq request per key at the same time, 8 posts each; the same post text again (reposts) is answered from a cache
* never holds a deal up: after `DEAL_ML_LIVE_TIMEOUT_MS` (6 s), or when Groq is limited / busy / switched off on the page, the **in-house model**
  answers (Deal Radar takes it the cautious way) and, last, Deal Radar's own rules
* the page's **Groq labelling** switch turns this path off too

## Groq models and limits
Default models `openai/gpt-oss-120b, openai/gpt-oss-20b, qwen/qwen3.8-27b` (`DEAL_ML_GROQ_MODELS` to change): the chat models this account lists, each
30 requests/min, 1K requests/day, 8K tokens/min, 200K tokens/day. The prompt-guard / safeguard models are classifiers and are never used;
`allam-2-7b` (Arabic-focused) can be added but is not a default. A post costs roughly 300 tokens, so one organisation's three models carry on
the order of 1,500 to 1,900 posts a day: keys of the same Groq organisation **share** these limits, keys of other accounts add up. A daily
limit keeps a model out until Groq's reset, a per-minute one only briefly, and a key/model with too little left is skipped before it earns a 429.

## API
* `POST /deal-ml/parse` – open by default (no key, no sign-in); once an admin saves Deal Radar's `ADMIN_TOKEN` on the page it is the gate (`X-Admin-Token`, only a keyed hash is stored). Body `{ text, rules?, channel?, postId?, mode? }` or
  `{ items: [...25] }` → `{ modelVersion, results: [{ isDeal, title, price, mrp, confidence }] }`. `rules` is Deal Radar's own answer, kept for the live comparison.
* `GET /deal-ml/ping` – model version (same gate).
* `GET /deal-ml/groq`, `POST /deal-ml/groq/refresh` – the **Groq limits** page: per key and model, the limits Groq itself reported (requests/day and tokens/minute from response headers, exact numbers from rate-limit answers, incl. tokens/day), reset times, and this server's own usage per day. Nothing is assumed: a number appears once Groq has sent it. Keys of one Groq organisation share its limits.
* `GET /deal-ml/overview`, `POST /deal-ml/control` – the page (signed-in owner): pause/resume crawl, label, train; train now; labels per day; channels.

## Settings
| env | default | |
|---|---|---|
| `DEAL_ML` | on | `off` disables the whole routine |
| `GROQ_API_KEY`… | – | labelling needs at least one key |
| `DEAL_ML_SINCE` | 1 Jan this year | how far back to crawl |
| `DEAL_ML_PER_TEMPLATE` / `DEAL_ML_MAX_POSTS` | 25 / 60000 | database size limits |
| `DEAL_ML_TICK_SECONDS` / `DEAL_ML_LABEL_GAP_MS` / `DEAL_ML_BATCH` / `DEAL_ML_PAGES_PER_TICK` | 20 / 6000 / 8 / 20 | pacing |
| `DEAL_ML_MIN_NEW_LABELS` / `DEAL_ML_TRAIN_GAP_MS` / `DEAL_ML_MAX_TRAIN` | 40 / 300000 / 30000 | labels that trigger a retrain, minimum gap between trainings, cap on training examples |

## Deal Radar side
Set `DEAL_ML_URL` (this API's address) and `DEAL_ML_MODE` there. Deal Radar sends its own `ADMIN_TOKEN` as `X-Admin-Token`, so turning the gate on needs nothing more than saving that token on the page:
`shadow` (default: ask and record, change nothing) → `title` (the model may only trim noise out of the rules' title) → `full`
(title replaced when the model is very sure, plus a price/MRP the rules missed). Move up only when the page's **Live from Deal Radar** table shows the model ahead of the rules on Groq-checked posts.

## Rebuild the seed
`node scripts/dealml-train-seed.js labelled.jsonl` (format in the script header). Tests: `npm test` (`tests/dealMl*.test.js`).
