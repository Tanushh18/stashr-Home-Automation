/* Conversations live in this browser (IndexedDB, falls back to memory): photos are too big for localStorage. */
const DB = "stashr-chat", STORE = "chats";
let dbp = null;
const open = () => {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
  return dbp;
};
const memory = new Map();
const tx = async (mode, fn) => {
  const db = await open();
  if (!db) return fn(null);
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
    t.onerror = () => reject(t.error);
  });
};

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export async function loadChats() {
  const list = await tx("readonly", (s) => (s ? s.getAll() : { result: [...memory.values()] }));
  // an answer cut off by a reload or a closed tab is not "still typing"
  for (const c of list || []) for (const m of c.messages || []) if (m.pending) { m.pending = false; if (!m.text) m.error = "Interrupted. Press regenerate to try again."; }
  return (list || []).sort((a, b) => b.updatedAt - a.updatedAt);
}
export const saveChat = (chat) => tx("readwrite", (s) => (s ? s.put(chat) : memory.set(chat.id, chat)));
export const deleteChat = (id) => tx("readwrite", (s) => (s ? s.delete(id) : memory.delete(id)));

/* Sidebar groups, like the usual chat apps. */
export function groupChats(chats, now = Date.now()) {
  const day = 86400000;
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  const groups = [["Today", []], ["Yesterday", []], ["Previous 7 days", []], ["Previous 30 days", []], ["Older", []]];
  for (const c of chats) {
    const t = c.updatedAt;
    const i = t >= t0 ? 0 : t >= t0 - day ? 1 : t >= t0 - 7 * day ? 2 : t >= t0 - 30 * day ? 3 : 4;
    groups[i][1].push(c);
  }
  return groups.filter(([, l]) => l.length);
}

export const titleFrom = (text) => {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t ? (t.length > 42 ? t.slice(0, 40).trim() + "…" : t) : "New chat";
};
