const { describe, test } = require("node:test");
const expect = require("./expect");
const { projectListRows } = require("../utils/registryProjectLists");

describe("project lists on the Server URLs page", () => {
    const docs = [
        { app: "stashr-password-manager", urls: ["https://api.130-210-11-74.sslip.io"], updatedAt: "2026-11-25T01:00:00Z" },
        { app: "old-list", urls: [] }
    ];

    test("each list is mapped to the project that publishes it, named after the project", () => {
        const rows = projectListRows(docs, [{ id: "p1", name: "Stashr (password-manager)", registryApp: "Stashr-Password-Manager" }, { id: "p2", name: "Other", registryApp: "" }]);
        const row = rows.find((r) => r.app === "stashr-password-manager");
        expect(row.label).toBe("Stashr (password-manager)");
        expect(row.project).toEqual({ id: "p1", name: "Stashr (password-manager)" });
        expect(row.urls).toEqual(["https://api.130-210-11-74.sslip.io"]);
        expect(row.saved).toBe(true);
        expect(row.perProject).toBe(true);
    });

    test("a list no project points at keeps its own name and is empty-safe", () => {
        const rows = projectListRows(docs, []);
        const old = rows.find((r) => r.app === "old-list");
        expect(old.project).toBe(null);
        expect(old.label).toBe("old-list");
        expect(old.urls).toEqual([]);
        expect(old.saved).toBe(false);
        expect(projectListRows(undefined, undefined)).toEqual([]);
    });

    test("sorted by name", () => {
        const rows = projectListRows([{ app: "b-list", urls: ["https://b.example"] }, { app: "a-list", urls: ["https://a.example"] }], []);
        expect(rows.map((r) => r.app)).toEqual(["a-list", "b-list"]);
    });
});
