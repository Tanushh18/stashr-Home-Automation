/** At most `max` events per `windowMs` for one key. */
function rateLimiter(max, windowMs) {
    const hits = new Map();
    return (key, now = Date.now()) => {
        const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
        if (list.length >= max) { hits.set(key, list); return false; }
        list.push(now); hits.set(key, list);
        return true;
    };
}

module.exports = { rateLimiter };
