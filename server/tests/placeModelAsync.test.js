const { test } = require("node:test");
const assert = require("node:assert/strict");
const model = require("../utils/placeModel");
const { month } = require("./helpers/placeSim");

test("the async cross-validation gives the same score as the sync one and reports progress", async () => {
    const series = [month(7).samples];
    const full = model.train(series, {});
    const seen = [];
    const a = await model.crossValidateAsync(series, { full, holdOut: 5 }, (p) => { seen.push(p); });
    const b = model.crossValidate(series, { full, holdOut: 5 });
    assert.deepEqual(a, b);
    assert.ok(seen.length >= 1 && seen[seen.length - 1].total === seen[0].total);
    assert.ok(seen.every((p, i) => i === 0 || p.done > seen[i - 1].done));
});
