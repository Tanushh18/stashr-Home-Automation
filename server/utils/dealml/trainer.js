/*
 * Trains the model on labelled posts: a fixed split (a post's hash decides test or train, so the test set never changes
 * and day-to-day numbers are comparable), several shuffled passes, then scores model and baseline on the held-out posts.
 */
const { DealModel, hash } = require("./model");
const baseline = require("./baseline");
const { evaluate } = require("./evaluate");

const TEST_PERCENT = 15;
const isTest = (key) => hash(`split:${key}`) % 100 < TEST_PERCENT;

// deterministic shuffle so a run can be repeated exactly
function shuffle(arr, seed = 1) {
    let s = seed >>> 0 || 1;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    return arr;
}

/**
 * items: [{ key, text, label, weight? }]  (weight: how much to trust this label, e.g. Groq 1, rule parser 0.5)
 * opts: { model?, epochs, lr }  -> { model, metrics, baseline, train, test }
 */
function train(items, { model = null, epochs = 6, lr = 0.4, onProgress = null } = {}) {
    const m = model || new DealModel();
    const trainItems = [], testItems = [];
    for (const it of items) (isTest(it.key) ? testItems : trainItems).push(it);
    const examples = [];
    for (const it of trainItems) for (const e of m.examplesFor(it.text, it.label)) { e.weight = it.weight || 1; examples.push(e); }
    for (let ep = 0; ep < epochs; ep++) {
        shuffle(examples, 7 + ep);
        m.fit(examples, { lr: lr / (1 + ep * 0.5) });
        if (onProgress) onProgress({ epoch: ep + 1, epochs, examples: examples.length });
    }
    m.meta = { ...m.meta, version: (m.meta.version || 0) + 1, trainedAt: new Date().toISOString(), examples: (m.meta.examples || 0) + trainItems.length };
    const metrics = evaluate(testItems, (t) => m.predict(t));
    const base = evaluate(testItems, (t) => baseline.predict(t));
    return { model: m, metrics, baseline: base, train: trainItems.length, test: testItems.length };
}

/**
 * Same as train(), but gives the event loop back between chunks, so the API stays responsive while it runs inside the server.
 * `previous` (optional) is scored on the same hold-out BEFORE any update, to show what this run changed.
 */
async function trainAsync(items, { model = null, epochs = 4, lr = 0.4, chunk = 40000, onProgress = null } = {}) {
    const tick = () => new Promise((r) => setImmediate(r));
    const m = model || new DealModel();
    const trainItems = [], testItems = [];
    for (const it of items) (isTest(it.key) ? testItems : trainItems).push(it);
    const previous = model ? evaluate(testItems, (t) => m.predict(t)) : null;
    const examples = [];
    for (let i = 0; i < trainItems.length; i++) {
        const it = trainItems[i];
        for (const e of m.examplesFor(it.text, it.label)) { e.weight = it.weight || 1; examples.push(e); }
        if (i % 2000 === 1999) await tick();
    }
    for (let ep = 0; ep < epochs; ep++) {
        shuffle(examples, 11 + ep);
        const stepLr = lr / (1 + ep * 0.5);
        for (let i = 0; i < examples.length; i += chunk) { m.fit(examples.slice(i, i + chunk), { lr: stepLr }); await tick(); }
        if (onProgress) onProgress({ epoch: ep + 1, epochs, examples: examples.length });
    }
    m.meta = { ...m.meta, version: (m.meta.version || 0) + 1, trainedAt: new Date().toISOString(), examples: (m.meta.examples || 0) + trainItems.length };
    const metrics = evaluate(testItems, (t) => m.predict(t));
    const base = evaluate(testItems, (t) => baseline.predict(t));
    return { model: m, metrics, baseline: base, previous, train: trainItems.length, test: testItems.length };
}

module.exports = { train, trainAsync, isTest, shuffle, TEST_PERCENT };
