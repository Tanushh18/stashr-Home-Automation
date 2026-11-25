/*
 * The public server lists that belong to a project (project.registryApp, e.g. /registry/stashr-password-manager) next to the built-in apps.
 * They used to be editable only inside the project, so the Server URLs page missed them. Pure helper: no I/O.
 */

/**
 * docs:     registry documents owned by this account that are not a built-in app
 * projects: [{ id, name, registryApp }] the account's projects that publish a list
 * Returns one row per list, each with the project it belongs to (or null when no project points at it any more).
 */
function projectListRows(docs, projects) {
    const byApp = new Map();
    for (const p of projects || []) {
        const app = String(p && p.registryApp || "").trim().toLowerCase();
        if (app && !byApp.has(app)) byApp.set(app, { id: String(p.id), name: String(p.name || "").slice(0, 80) });
    }
    return (docs || []).map((d) => {
        const project = byApp.get(d.app) || null;
        return {
            app: d.app,
            label: project ? project.name : d.app,
            project,
            urls: Array.isArray(d.urls) ? d.urls : [],
            saved: Boolean(d.urls && d.urls.length),
            updatedAt: d.updatedAt || null,
            perProject: true
        };
    }).sort((a, b) => a.label.localeCompare(b.label));
}

module.exports = { projectListRows };
