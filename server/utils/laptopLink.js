/**
 * The laptop as a Jarvis device: a signed-in Stashr website tab on the Mac checks in every few seconds (client LaptopLink) with the
 * laptop's battery and whether the tab is visible, and takes the commands waiting for it ("play this YouTube video"). Kept in
 * memory: a command not picked up within 2 minutes is dropped (nobody wants a song an hour late); the status is kept for the
 * combined view. One server process (the leader) handles all of it.
 */
const TTL_MS = 2 * 60 * 1000;
const ONLINE_MS = 90 * 1000;
const links = new Map();         // owner -> { seen, battery, charging, visible, name, commands: [{ id, type, args, at }] }

const of = (owner) => { const k = String(owner); if (!links.has(k)) links.set(k, { seen: 0, commands: [] }); return links.get(k); };

/** A check-in from the tab -> the commands to do now. */
function poll(owner, { battery, charging, visible, name } = {}, now = Date.now()) {
    const l = of(owner);
    l.seen = now;
    if (Number.isFinite(Number(battery)) && battery !== null) l.battery = Math.max(0, Math.min(100, Math.round(Number(battery))));
    if (typeof charging === "boolean") l.charging = charging;
    l.visible = visible === true;
    if (name) l.name = String(name).slice(0, 40);
    const out = l.commands.filter((c) => now - c.at < TTL_MS);
    l.commands = [];
    return out;
}

/** -> the queued command, or null when no tab has checked in recently. */
function queue(owner, type, args = {}, now = Date.now()) {
    const l = of(owner);
    if (now - l.seen > ONLINE_MS) return null;
    const c = { id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, type, args, at: now };
    l.commands.push(c);
    l.commands = l.commands.slice(-5);
    return c;
}

/** { online, battery, charging, seenSecAgo } for the combined view. */
function status(owner, now = Date.now()) {
    const l = links.get(String(owner));
    if (!l || !l.seen) return { online: false };
    return { online: now - l.seen < ONLINE_MS, battery: l.battery ?? null, charging: Boolean(l.charging), visible: Boolean(l.visible), seenSecAgo: Math.round((now - l.seen) / 1000), name: l.name || "Laptop" };
}

/** One line for Jarvis. Pure apart from the map. */
function line(owner, now = Date.now()) {
    const s = status(owner, now);
    if (!s.online) return "Laptop: no Stashr tab open on it right now.";
    return `Laptop: online${s.battery !== null ? `, battery ${s.battery}%${s.charging ? " (charging)" : ""}` : ""}${s.visible ? ", Stashr open in front" : ""}.`;
}

module.exports = { poll, queue, status, line, links, TTL_MS, ONLINE_MS };
