/* The servers set up from Projects, gathered from every project into one list (the "Project servers" page).
   Each project keeps its own `serverUrls` ([{ url, enabled, auto }]) and the name of the public list that carries the
   switched-on ones (`registryApp`, read by apps at <Stashr>/registry/<name>). Pure functions: no network, no React. */

const originOf = (u) => { try { return new URL(String(u || "")).origin.toLowerCase(); } catch { return ""; } };

/** The Render / hosting server that answers at this address (matched by origin), or null. */
export function matchRender(url, renderServers = []) {
  const o = originOf(url);
  if (!o) return null;
  return (renderServers || []).find((s) => originOf(s.url) === o) || null;
}

/** One row per server per project, sorted by project then address. */
export function collectServers(projects = [], renderServers = []) {
  const rows = [];
  for (const p of projects || []) {
    for (const s of p.serverUrls || []) {
      const r = matchRender(s.url, renderServers);
      rows.push({
        key: `${p.id}|${s.url}`,
        projectId: p.id,
        projectName: p.name || "(untitled project)",
        projectStatus: p.status || "",
        hosting: p.hostingProvider || "",
        url: s.url,
        enabled: s.enabled !== false,
        auto: Boolean(s.auto),
        listName: p.registryApp || "",
        render: r ? { name: r.name || "", suspended: Boolean(r.suspended), plan: r.plan || "", region: r.region || "", account: r.accountName || "", provider: r.providerLabel || "Render" } : null,
      });
    }
  }
  return rows.sort((a, b) => a.projectName.localeCompare(b.projectName) || a.url.localeCompare(b.url));
}

/** A server needs a look when a check says it is down or its host says it is suspended. */
export const isProblem = (row, status = {}) => status[row.url]?.state === "down" || Boolean(row.render?.suspended);

export function summarize(rows = [], status = {}) {
  const projects = new Set(rows.map((r) => r.projectId));
  const s = { projects: projects.size, servers: rows.length, enabled: 0, off: 0, auto: 0, manual: 0, up: 0, down: 0, unchecked: 0, suspended: 0, problems: 0, lists: new Set() };
  for (const r of rows) {
    if (r.enabled) s.enabled++; else s.off++;
    if (r.auto) s.auto++; else s.manual++;
    const st = status[r.url]?.state;
    if (st === "up") s.up++; else if (st === "down") s.down++; else s.unchecked++;
    if (r.render?.suspended) s.suspended++;
    if (isProblem(r, status)) s.problems++;
    if (r.listName && r.enabled) s.lists.add(r.listName);
  }
  s.lists = s.lists.size;
  return s;
}

/** `only`: all | problems | off | auto | manual. `q` matches the project name, address, list name and host. */
export function filterRows(rows = [], { q = "", only = "all" } = {}, status = {}) {
  const needle = String(q || "").trim().toLowerCase();
  return rows.filter((r) => {
    if (only === "problems" && !isProblem(r, status)) return false;
    if (only === "off" && r.enabled) return false;
    if (only === "auto" && !r.auto) return false;
    if (only === "manual" && r.auto) return false;
    if (!needle) return true;
    return [r.projectName, r.url, r.listName, r.hosting, r.render?.name, r.render?.provider].some((v) => String(v || "").toLowerCase().includes(needle));
  });
}

/** [{ id, name, hosting, listName, rows }] in the order the rows come. */
export function groupByProject(rows = []) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.projectId)) map.set(r.projectId, { id: r.projectId, name: r.projectName, hosting: r.hosting, listName: r.listName, status: r.projectStatus, rows: [] });
    map.get(r.projectId).rows.push(r);
  }
  return [...map.values()];
}
