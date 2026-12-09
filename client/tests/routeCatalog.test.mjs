import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ROUTE_CATALOG, DIRECTORY_CATEGORIES, ROUTE_KIND_LABEL } from "../src/lib/routeCatalog.js";

const appSource = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
const appPaths = [...appSource.matchAll(/path="([^"]+)"/g)].map((match) => match[1]);
const catalogPaths = ROUTE_CATALOG.map((item) => item.path);

test("every React Router path is listed in the Stashr directory", () => {
  const indexed = new Set(catalogPaths);
  const missing = [...new Set(appPaths)].filter((path) => !indexed.has(path));
  assert.deepEqual(missing, []);
});

test("Overview contains the searchable, grouped all-functions directory", async () => {
  const source = await readFile(new URL("../src/Pages/Dashboard/FunctionDirectory.jsx", import.meta.url), "utf8");
  assert.match(source, /ROUTE_CATALOG\.filter/);
  assert.match(source, /DIRECTORY_CATEGORIES/);
  assert.match(source, /const needle = query\.trim\(\)\.toLowerCase\(\)/);
  assert.match(source, /item\.openTo/);
  assert.match(source, /dashboard-all-functions/);
});

test("route directory entries have unique path keys", () => {
  assert.equal(new Set(catalogPaths).size, catalogPaths.length);
});

test("dynamic record routes are never sent to a placeholder ID or token", () => {
  const dynamic = ROUTE_CATALOG.filter((item) => item.kind === "dynamic");
  assert.ok(dynamic.length > 0);
  for (const item of dynamic) {
    assert.ok(item.openTo && !item.openTo.includes(":id") && !item.openTo.includes(":token"), item.path);
  }
});

test("every indexed destination has a known category, kind and opening path", () => {
  for (const item of ROUTE_CATALOG) {
    assert.ok(DIRECTORY_CATEGORIES.includes(item.category), item.path);
    assert.ok(ROUTE_KIND_LABEL[item.kind], item.path);
    assert.ok(typeof item.openTo === "string" && item.openTo.startsWith("/"), item.path);
    assert.ok(item.title && item.description, item.path);
  }
});

test("the directory indexes each Smart Home and Photo Cloud sub-view", () => {
  for (const key of ["overview", "devices", "security", "automations", "insights", "media", "health"]) {
    assert.ok(catalogPaths.includes(`/smart-home?tab=${key}`));
  }
  for (const key of ["photos", "videos", "drive", "all", "sync"]) {
    assert.ok(catalogPaths.includes(`/photos?view=${key}`));
  }
});

test("Smart Home card deep links point to real stable section anchors", async () => {
  const extras = await readFile(new URL("../src/Pages/SmartHome/HomeExtras.jsx", import.meta.url), "utf8");
  const smartHome = await readFile(new URL("../src/Pages/SmartHome/SmartHome.jsx", import.meta.url), "utf8");
  const renderUi = await readFile(new URL("../src/Pages/Render/RenderUi.jsx", import.meta.url), "utf8");
  const source = extras + smartHome;
  const deepLinks = ROUTE_CATALOG.filter((item) => item.path.startsWith("/smart-home?") && item.path.includes("#sh-"));
  assert.ok(deepLinks.length >= 15, "Expected card-level Smart Home destinations");
  assert.match(renderUi, /<section id={id}/, "Shared Section component must render the anchor ID");
  for (const item of deepLinks) {
    const anchor = item.path.split("#")[1];
    assert.ok(source.includes(`id="${anchor}"`), `Missing Smart Home card anchor: ${anchor}`);
  }
});

test("deep-link navigation opens collapsed Details ancestors before scrolling", () => {
  assert.match(appSource, /if \(ancestor\.tagName === "DETAILS"\) ancestor\.open = true/);
});

test("function-index deep links match actual page anchors or supported tab routes", async () => {
  const pageFiles = {
    "/dashboard": "../src/Pages/Dashboard/Dashboard.jsx",
    "/projects": "../src/Pages/Projects/Projects.jsx",
    "/projects/deploy": "../src/Pages/Projects/ProjectDeploy.jsx",
    "/projects/:id": "../src/Pages/Projects/ProjectDetail.jsx",
    "/passwords": "../src/Pages/Passwords/Passwords.jsx",
    "/smart-home": "../src/Pages/SmartHome/SmartHome.jsx",
    "/whatsapp": "../src/Pages/WhatsApp/WhatsAppSender.jsx",
    "/sms": "../src/Pages/Sms/SmsSender.jsx",
    "/money": "../src/Pages/Money/Money.jsx",
    "/bills": "../src/Pages/Bills/Bills.jsx",
    "/reminders": "../src/Pages/Reminders/Reminders.jsx",
    "/linkedin": "../src/Pages/LinkedIn/LinkedInApply.jsx",
    "/photos": "../src/Pages/PhotoCloud/PhotoCloud.jsx",
    "/services": "../src/Pages/Services/Services.jsx",
    "/ai": "../src/Pages/AIInfra/AIInfra.jsx",
    "/groq": "../src/Pages/GroqPool/GroqPool.jsx",
    "/ggnhome-admin": "../src/Pages/GgnAdmin/GgnAdmin.jsx",
    "/deal-model": "../src/Pages/DealModel/DealModel.jsx",
    "/security-center": "../src/Pages/SecurityCenter/SecurityCenter.jsx",
    "/server-manager": "../src/Pages/ServerManager/ServerManager.jsx",
    "/cron": "../src/Pages/Cron/Cron.jsx",
    "/vehicles": "../src/Pages/Vehicles/Vehicles.jsx",
    "/project-servers": "../src/Pages/ProjectServers/ProjectServers.jsx",
    "/servers": "../src/Pages/Servers/Servers.jsx",
    "/admin": "../src/Pages/Admin/Admin.jsx",
    "/app-updates": "../src/Pages/AppUpdates/AppUpdates.jsx",
    "/apps": "../src/Pages/Apps/Apps.jsx",
    "/media": "../src/Pages/Media/Media.jsx",
    "/shine/crm": "../src/Pages/ShineCrm/ShineCrm.jsx",
    "/shine/ids": "../src/Pages/ShineCrm/ShineCrm.jsx",
  };
  const pages = new Map();
  for (const [route, file] of Object.entries(pageFiles)) {
    pages.set(route, await readFile(new URL(file, import.meta.url), "utf8"));
  }
  pages.set("/smart-home", pages.get("/smart-home") + await readFile(new URL("../src/Pages/SmartHome/HomeExtras.jsx", import.meta.url), "utf8"));
  pages.set("/dashboard", pages.get("/dashboard")
    + await readFile(new URL("../src/Pages/Dashboard/FunctionDirectory.jsx", import.meta.url), "utf8")
    + await readFile(new URL("../src/Pages/Dashboard/LiveTabletQueueOverview.jsx", import.meta.url), "utf8"));
  const renderSource = await readFile(new URL("../src/Pages/Render/RenderDashboard.jsx", import.meta.url), "utf8");
  const deepLinks = ROUTE_CATALOG.filter((item) => item.path.includes("#"));
  assert.ok(deepLinks.length >= 70, "The function index should include many direct in-page destinations");
  for (const item of deepLinks) {
    const [routeWithQuery, anchor] = item.path.split("#");
    const route = routeWithQuery.split("?")[0];
    if (route === "/settings") continue; // covered by the real SECTIONS config test above
    if (route === "/render") {
      assert.ok(renderSource.includes(`["${anchor}"`), `Missing Render tab: ${anchor}`);
      continue;
    }
    const source = pages.get(route);
    assert.ok(source, `No source mapping for deep link: ${item.path}`);
    const staticAnchor = source.includes(`id="${anchor}"`);
    const generatedGgnAdminAnchor = route === "/ggnhome-admin" && /^ggnadmin-/.test(anchor) && source.includes("ggnadmin-${tab.id}");
    const projectTabAnchor = route === "/projects/:id" && ["overview", "servers", "deploys", "details"].includes(anchor) && source.includes("id={tab}");
    assert.ok(staticAnchor || generatedGgnAdminAnchor || projectTabAnchor, `Missing page anchor: ${item.path}`);
  }
});

test("Settings deep links match the page's real section configuration", async () => {
  const settingsSource = await readFile(new URL("../src/Pages/Settings/Settings.jsx", import.meta.url), "utf8");
  const start = settingsSource.indexOf("const SECTIONS = [");
  const end = settingsSource.indexOf("];", start);
  assert.ok(start >= 0 && end > start, "Settings section list was not found");
  const sectionSource = settingsSource.slice(start, end);
  const configured = new Set([...sectionSource.matchAll(/"([^"]+)"/g)].map((match) => match[1]));
  for (const id of ["account", "security", "devices", "appearance", "integrations", "chat", "data", "danger"]) {
    assert.ok(configured.has(id), `Missing Settings section: ${id}`);
    assert.ok(catalogPaths.includes(`/settings#${id}`), `Missing indexed link: ${id}`);
  }
});
