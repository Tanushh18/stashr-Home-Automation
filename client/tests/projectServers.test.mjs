import test from "node:test";
import assert from "node:assert/strict";
import { collectServers, summarize, filterRows, groupByProject, matchRender, isProblem } from "../src/lib/projectServers.js";

const projects = [
  { id: "p2", name: "ggnHome", status: "live", hostingProvider: "Render", registryApp: "ggnhome", serverUrls: [{ url: "https://ggnhome-server.onrender.com", enabled: true, auto: true }, { url: "https://api.ggnhome.com", enabled: false }] },
  { id: "p1", name: "Deal Radar", status: "live", hostingProvider: "Render", registryApp: "dealradar", serverUrls: [{ url: "https://dealradar.ggnhome.com", enabled: true }] },
  { id: "p3", name: "No servers", serverUrls: [] },
  { id: "p4", name: "Untouched" },
];
const render = [
  { name: "ggnhome-server", url: "https://GGNHOME-server.onrender.com/", suspended: false, plan: "free", region: "oregon", accountName: "Main", providerLabel: "Render" },
  { name: "old-api", url: "https://api.ggnhome.com", suspended: true, plan: "free", region: "", accountName: "Side", providerLabel: "Render" },
];

test("servers from every project are gathered into one sorted list; projects without servers add nothing", () => {
  const rows = collectServers(projects, render);
  assert.deepEqual(rows.map((r) => `${r.projectName}|${r.url}`), [
    "Deal Radar|https://dealradar.ggnhome.com",
    "ggnHome|https://api.ggnhome.com",
    "ggnHome|https://ggnhome-server.onrender.com",
  ]);
  assert.equal(collectServers(null).length, 0);
});

test("each server is matched to its Render server by origin (case and trailing slash do not matter)", () => {
  const rows = collectServers(projects, render);
  const ggn = rows.find((r) => r.url === "https://ggnhome-server.onrender.com");
  assert.equal(ggn.render.name, "ggnhome-server");
  assert.equal(ggn.render.plan, "free");
  assert.equal(rows.find((r) => r.url === "https://dealradar.ggnhome.com").render, null);
  assert.equal(matchRender("not a url", render), null);
});

test("on/off, automatic/manual and the public list name come from the project's own rows", () => {
  const rows = collectServers(projects, render);
  const off = rows.find((r) => r.url === "https://api.ggnhome.com");
  assert.equal(off.enabled, false);
  assert.equal(off.auto, false);
  assert.equal(off.listName, "ggnhome");
  assert.equal(rows.find((r) => r.auto).url, "https://ggnhome-server.onrender.com");
});

test("summary counts servers, on/off, auto/manual, checks, suspended hosts and public lists", () => {
  const rows = collectServers(projects, render);
  const status = { "https://dealradar.ggnhome.com": { state: "up" }, "https://ggnhome-server.onrender.com": { state: "down" } };
  const s = summarize(rows, status);
  assert.deepEqual({ projects: s.projects, servers: s.servers, enabled: s.enabled, off: s.off, auto: s.auto, manual: s.manual }, { projects: 2, servers: 3, enabled: 2, off: 1, auto: 1, manual: 2 });
  assert.deepEqual({ up: s.up, down: s.down, unchecked: s.unchecked, suspended: s.suspended, problems: s.problems, lists: s.lists }, { up: 1, down: 1, unchecked: 1, suspended: 1, problems: 2, lists: 2 });
});

test("a server is a problem when a check says down or its host says suspended", () => {
  const rows = collectServers(projects, render);
  assert.equal(isProblem(rows.find((r) => r.url === "https://api.ggnhome.com"), {}), true);          // suspended on Render
  assert.equal(isProblem(rows.find((r) => r.url === "https://dealradar.ggnhome.com"), {}), false);
  assert.equal(isProblem(rows.find((r) => r.url === "https://dealradar.ggnhome.com"), { "https://dealradar.ggnhome.com": { state: "down" } }), true);
});

test("filters: search, problems, off, auto, manual", () => {
  const rows = collectServers(projects, render);
  assert.equal(filterRows(rows, { q: "deal" }).length, 1);
  assert.equal(filterRows(rows, { q: "oregon" }).length, 0);              // region is not searched, the host name is
  assert.equal(filterRows(rows, { q: "ggnhome-server" }).length, 1);
  assert.equal(filterRows(rows, { only: "problems" }).length, 1);
  assert.equal(filterRows(rows, { only: "off" }).length, 1);
  assert.equal(filterRows(rows, { only: "auto" }).length, 1);
  assert.equal(filterRows(rows, { only: "manual" }).length, 2);
  assert.equal(filterRows(rows, {}).length, 3);
});

test("grouping keeps one block per project in order", () => {
  const groups = groupByProject(collectServers(projects, render));
  assert.deepEqual(groups.map((g) => [g.name, g.rows.length]), [["Deal Radar", 1], ["ggnHome", 2]]);
  assert.equal(groups[1].listName, "ggnhome");
});
