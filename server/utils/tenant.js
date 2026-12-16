/*
 * One server, one database, separate tables: work done for another applicant (flag = their user name, e.g. "yashasvi") reads and
 * writes the `<name>_*` collections, everything else reads and writes yours. The same code serves all; which tables it sees
 * follows the request (or the timer) it runs in.
 */
const { AsyncLocalStorage } = require("async_hooks");
const mongoose = require("mongoose");

const FLAG = "yashasvi";                       // the first of them
const store = new AsyncLocalStorage();
const current = () => store.getStore() || "";
const isFriend = () => current() !== "";
/** Runs fn (and everything it starts) on that applicant's tables. */
const as = (flag, fn) => {
    if (!/^[a-z0-9]{2,30}$/.test(flag || "")) throw new Error("Unknown applicant.");
    return store.run(flag, fn);
};
const asFriend = (fn) => as(FLAG, fn);
/** Every other applicant's flag (their accounts live in one shared list). */
async function flags() {
    const rows = await require("../models/friendAccount").find({ role: "friend" }).select("username").lean();
    return rows.map((r) => r.username).filter((u) => /^[a-z0-9]{2,30}$/.test(u));
}
/** Runs fn once on each applicant's tables, one after another. */
async function each(fn) {
    for (const flag of await flags()) await as(flag, fn);
}

/** A mongoose model that is your collection, or `<flag>_<collection>` inside as(flag, …). */
function model(name, schema) {
    const own = mongoose.models[name] || mongoose.model(name, schema);
    const pick = () => {
        const flag = current();
        if (!flag) return own;
        const other = `${flag}_${name}`;
        return mongoose.models[other] || mongoose.model(other, schema, `${flag}_${own.collection.collectionName}`);
    };
    return new Proxy(own, {
        get(_, key) {
            const m = pick();
            const value = key in m ? m[key] : own[key];
            return typeof value === "function" && key !== "constructor" ? value.bind(m) : value;
        },
        construct(_, args) { const M = pick(); return new M(...args); }
    });
}

module.exports = { FLAG, current, isFriend, asFriend, as, each, flags, model };
