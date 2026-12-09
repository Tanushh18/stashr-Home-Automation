import test from "node:test";
import assert from "node:assert/strict";
import { navGroups, bottomItems, isActivePath, activeEntry } from "../src/lib/navigation.js";

const allItems = (groups) => groups.flatMap((group) => group.items.flatMap((item) => [item, ...(item.children || [])]));
const labels = (groups) => allItems(groups).map((item) => item.label);
const group = (profile, id) => navGroups(profile).find((item) => item.id === id);

test("signed-in users see Overview as the only dashboard entry in Vault", () => {
  const groups = navGroups({ features: {} });
  assert.equal(groups[0].id, "vault");
  assert.deepEqual(groups[0].items.map((item) => item.to), ["/dashboard", "/passwords", "/security-center"]);
  assert.ok(!labels(groups).includes("All functions"));
  assert.equal(groups[0].items[0].label, "Overview");
});

test("feature flags hide personal and infrastructure dropdowns when their modules are disabled", () => {
  const groups = navGroups({ features: {
    photos: false, chat: false, projects: false, smartHome: false, money: false,
    servers: false, services: false, cron: false
  } });
  assert.deepEqual(groups.map((item) => item.id), ["vault", "workspace"]);
  assert.deepEqual(group({ features: { photos: false, chat: false, projects: false, smartHome: false, money: false, servers: false, services: false, cron: false } }, "workspace").items.map((item) => item.to), ["/ai"]);
});

test("Money, reminders, bills and vehicles sit together inside the Personal dropdown", () => {
  const personal = group({ features: {} }, "personal");
  assert.equal(personal.items.length, 1);
  assert.equal(personal.items[0].label, "Personal operations");
  assert.deepEqual(personal.items[0].children.map((item) => [item.to, item.label]), [
    ["/money", "My money"],
    ["/reminders", "My reminders"],
    ["/bills", "My bills"],
    ["/vehicles", "My vehicles"]
  ]);
  assert.ok(!group({ features: {} }, "workspace").items.some((item) => ["/money", "/reminders", "/bills", "/vehicles"].includes(item.to)));
  assert.ok(!group({ features: { money: false } }, "personal"));
});

test("projects, control centre, usage, service map, cron, AI, Groq and project server share one Infrastructure dropdown", () => {
  const infra = group({ isAdmin: true, features: {} }, "infra");
  assert.equal(infra.label, "Infrastructure & AI");
  assert.equal(infra.items.length, 1);
  assert.equal(infra.items[0].label, "Infrastructure");
  assert.deepEqual(infra.items[0].children.map((item) => [item.to, item.label]), [
    ["/projects", "Projects"],
    ["/render", "Control Center"],
    ["/services", "Usage"],
    ["/services/map", "Service map"],
    ["/cron", "Cron & alerts"],
    ["/ai", "AI Infrastructure"],
    ["/groq", "Groq pool"],
    ["/project-servers", "Project server"]
  ]);
  assert.ok(!group({ features: {} }, "workspace").items.some((item) => item.to === "/projects"));
});

test("infrastructure children continue to respect their feature and admin permissions", () => {
  const member = group({ features: {} }, "infra").items[0].children.map((item) => item.to);
  assert.deepEqual(member, ["/projects", "/render", "/services", "/services/map", "/cron", "/project-servers"]);
  const noProjects = group({ isAdmin: true, features: { projects: false, servers: false, services: false, cron: false } }, "infra").items[0].children.map((item) => item.to);
  assert.deepEqual(noProjects, ["/ai", "/groq"]);
  assert.ok(!labels(navGroups({ features: {} })).includes("Groq pool"));
  assert.ok(labels(navGroups({ isAdmin: true, features: {} })).includes("Groq pool"));
});

test("admin entries need isAdmin; the admin panel also needs its feature", () => {
  assert.ok(!labels(navGroups({ features: {} })).includes("Server URLs"));
  const admin = labels(navGroups({ isAdmin: true, features: {} }));
  assert.ok(!admin.includes("Server URLs") && !admin.includes("Admin panel"));
  assert.ok(admin.includes("Server Manager"));
  assert.ok(!labels(navGroups({ isAdmin: true, features: { adminPanel: true } })).includes("Admin panel"));
});

test("Photos keeps its place in Workspace and follows its feature flag", () => {
  const ws = group({ features: { photos: true } }, "workspace");
  assert.equal(ws.items[0].to, "/photos");
  assert.ok(!labels(navGroups({ features: { photos: false } })).includes("Photos"));
});

test("the most specific entry inside a dropdown is active", () => {
  const groups = navGroups({ isAdmin: true, features: {} });
  assert.equal(activeEntry(groups, "/services/map").to, "/services/map");
  assert.equal(activeEntry(groups, "/services").label, "Usage");
  assert.equal(activeEntry(groups, "/projects/abc/edit").to, "/projects");
  assert.equal(activeEntry(groups, "/project-servers").label, "Project server");
  assert.equal(activeEntry(groups, "/settings"), null);
  assert.ok(!isActivePath({ to: "/services", end: true }, "/services/map"));
});

test("the bottom bar keeps its compact destinations", () => {
  assert.deepEqual(bottomItems({ features: {} }).map((item) => item.to), ["/dashboard", "/passwords", "/security-center"]);
  assert.deepEqual(bottomItems({ features: { projects: true } }).map((item) => item.to), ["/dashboard", "/passwords", "/security-center"]);
});

test("Devices replaces the Smart Home link and keeps TV and Phones in one dropdown", () => {
  const devices = group({ features: {} }, "workspace").items.find((item) => item.to === "/devices");
  assert.ok(devices);
  assert.deepEqual(devices.children.map((child) => [child.to, child.label]), [["/devices/tv", "TV"], ["/devices/phones", "Phones"]]);
  assert.ok(!group({ features: {} }, "workspace").items.some((item) => item.to === "/smart-home"));
  assert.ok(!group({ features: { smartHome: false } }, "workspace").items.some((item) => item.to === "/devices"));
});

test("Products remain separate from Infrastructure and Admin", () => {
  const groups = navGroups({ isAdmin: true, features: {} });
  const products = group({ isAdmin: true, features: {} }, "products");
  assert.deepEqual(products.items.map((item) => item.to), ["/media", "/deal-model", "/ggnhome-admin"]);
  assert.ok(!group({ isAdmin: true, features: {} }, "admin").items.some((item) => ["/media", "/deal-model", "/groq"].includes(item.to)));
  assert.deepEqual(groups.map((item) => item.id), ["vault", "workspace", "personal", "products", "infra", "admin"]);
});

test("ShineOne Estate and Deal Radar still require admin; ggnHome follows Smart Home", () => {
  const memberProducts = group({ features: {} }, "products");
  assert.deepEqual(memberProducts.items.map((item) => item.to), ["/ggnhome-admin"]);
  const noHome = group({ isAdmin: true, features: { smartHome: false } }, "products");
  assert.deepEqual(noHome.items.map((item) => item.to), ["/media", "/deal-model"]);
  assert.ok(!group({ features: { smartHome: false } }, "products"));
});

test("Stashr Chat remains in Workspace right after Photos and follows its flag", () => {
  const ws = group({ features: { photos: true } }, "workspace");
  assert.equal(ws.items[1].to, "/chat");
  assert.ok(!labels(navGroups({ features: { chat: false } })).includes("Chat"));
});

test("Messaging and job automation keep their nested destinations", () => {
  const ws = group({ features: {} }, "workspace");
  const messaging = ws.items.find((item) => item.label === "Messaging");
  const jobs = ws.items.find((item) => item.label === "Job auto-apply");
  assert.deepEqual(messaging.children.map((item) => item.to), ["/whatsapp", "/sms"]);
  assert.deepEqual(jobs.children.map((item) => item.to), ["/linkedin", "/linkedin/company-sites", "/job-agent-test"]);
  assert.equal(activeEntry(navGroups({ features: {} }), "/whatsapp").label, "WhatsApp sender");
});
