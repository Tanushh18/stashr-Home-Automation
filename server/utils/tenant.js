/*
 * One server, one database, separate tables: work done for your friend (flag "yashasvi") reads and writes the `yashasvi_*`
 * collections, everything else reads and writes yours. The same code serves both; which tables it sees follows the request
 * (or the timer) it runs in.
 */
const { AsyncLocalStorage } = require("async_hooks");
const mongoose = require("mongoose");

const FLAG = "yashasvi";
const store = new AsyncLocalStorage();
const current = () => store.getStore() || "";
const isFriend = () => current() === FLAG;
/** Runs fn (and everything it starts) on the friend's tables. */
const asFriend = (fn) => store.run(FLAG, fn);

/** A mongoose model that is your collection, or `yashasvi_<collection>` inside asFriend(). */
function model(name, schema) {
    const own = mongoose.models[name] || mongoose.model(name, schema);
    const other = `${FLAG}_${name}`;
    const friends = () => mongoose.models[other] || mongoose.model(other, schema, `${FLAG}_${own.collection.collectionName}`);
    const pick = () => (isFriend() ? friends() : own);
    return new Proxy(own, {
        get(_, key) {
            const m = pick();
            const value = key in m ? m[key] : own[key];
            return typeof value === "function" && key !== "constructor" ? value.bind(m) : value;
        },
        construct(_, args) { const M = pick(); return new M(...args); }
    });
}

module.exports = { FLAG, current, isFriend, asFriend, model };
