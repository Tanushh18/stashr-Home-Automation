import test from "node:test";
import assert from "node:assert/strict";
import { navGroups, bottomItems, isActivePath, activeEntry } from "../src/lib/navigation.js";

const labels = (groups) => groups.flatMap((g) => g.items.map((i) => i.label));

test("signed-in users always see the vault group", () => {
  const groups = navGroups({ features: {} });
  assert.equal(groups[0].id, "vault");
  assert.deepEqual(groups[0].items.map((i) => i.to), ["/dashboard", "/index", "/passwords", "/security-center"]);
});

test("feature flags hide their entries; the personal AI API keeps Workspace visible", () => {
  const groups = navGroups({ features: { photos: false, chat: false, projects: false, smartHome: false, money: false, servers: false, services: false, cron: false } });
  assert.deepEqual(groups.map((g) => g.id), ["vault", "workspace"]);
  assert.deepEqual(groups[1].items.map((item) => item.to), ["/ai"]);
});

test("Money sits in Workspace by default and follows its feature flag", () => {
  const ws = navGroups({ features: {} }).find((g) => g.id === "workspace");
  assert.ok(ws.items.some((i) => i.to === "/money" && i.label === "Money"));
  assert.ok(!labels(navGroups({ features: { money: false } })).includes("Money"));
});

test("admin entries need isAdmin; the admin panel also needs its feature", () => {
  assert.ok(!labels(navGroups({ features: {} })).includes("Server URLs"));
  const admin = labels(navGroups({ isAdmin: true, features: {} }));
  assert.ok(admin.includes("Server URLs") && !admin.includes("Admin panel"));
  assert.ok(labels(navGroups({ isAdmin: true, features: { adminPanel: true } })).includes("Admin panel"));
});

test("Photos keeps its place in the navigation (Workspace, first)", () => {
  const ws = navGroups({ features: { photos: true } }).find((g) => g.id === "workspace");
  assert.equal(ws.items[0].to, "/photos");
});

test("the most specific entry is active", () => {
  const groups = navGroups({ features: {} });
  assert.equal(activeEntry(groups, "/services/map").to, "/services/map");
  assert.equal(activeEntry(groups, "/services").to, "/services");
  assert.equal(activeEntry(groups, "/projects/abc/edit").to, "/projects");
  assert.equal(activeEntry(groups, "/settings"), null);
  assert.ok(!isActivePath({ to: "/services", end: true }, "/services/map"));
});

test("bottom bar falls back to Security when Projects is off", () => {
  assert.deepEqual(bottomItems({ features: { projects: false } }).map((i) => i.to), ["/dashboard", "/passwords", "/security-center"]);
});

test("Smart home is in Workspace and can be switched off", () => {
  const ws = navGroups({ features: {} }).find((g) => g.id === "workspace");
  assert.ok(ws.items.some((i) => i.to === "/smart-home"));
  const off = navGroups({ features: { smartHome: false } }).find((g) => g.id === "workspace");
  assert.ok(!off.items.some((i) => i.to === "/smart-home"));
});

test("ShineOne Estate, Deal Radar and ggnHome sit together under one Products group", () => {
  const groups = navGroups({ isAdmin: true, features: {} });
  const products = groups.find((g) => g.id === "products");
  assert.equal(products.label, "Products");
  assert.deepEqual(products.items.map((i) => i.to), ["/media", "/deal-model", "/ggnhome-admin"]);
  // they no longer sit in Workspace or Admin
  assert.ok(!groups.find((g) => g.id === "workspace").items.some((i) => i.to === "/ggnhome-admin"));
  assert.ok(!groups.find((g) => g.id === "admin").items.some((i) => ["/media", "/deal-model", "/groq"].includes(i.to)));
  // the Groq pool (shared by every service, not only Deal Radar) sits under Infrastructure, admin only
  assert.ok(groups.find((g) => g.id === "infra").items.some((i) => i.to === "/groq" && i.label === "Groq pool"));
  // the order: Workspace, Products, Infrastructure, Admin
  assert.deepEqual(groups.map((g) => g.id), ["vault", "workspace", "products", "infra", "admin"]);
});

test("Products keeps each page's own access rule: ShineOne and Deal Radar need the admin, ggnHome follows Smart home", () => {
  const member = navGroups({ features: {} }).find((g) => g.id === "products");
  assert.deepEqual(member.items.map((i) => i.to), ["/ggnhome-admin"]);
  const noHome = navGroups({ isAdmin: true, features: { smartHome: false } }).find((g) => g.id === "products");
  assert.deepEqual(noHome.items.map((i) => i.to), ["/media", "/deal-model"]);
  assert.ok(!navGroups({ features: { smartHome: false } }).some((g) => g.id === "products"));          // an empty group disappears
});

test("Project servers is under Infrastructure and follows the Projects feature", () => {
  const infra = navGroups({ features: {} }).find((g) => g.id === "infra");
  assert.ok(infra.items.some((i) => i.to === "/project-servers" && i.label === "Project servers"));
  assert.ok(!labels(navGroups({ features: { projects: false } })).includes("Project servers"));
  const only = navGroups({ features: { servers: false, services: false, cron: false } }).find((g) => g.id === "infra");
  assert.deepEqual(only.items.map((i) => i.to), ["/project-servers"]);
});

test("the deal-model pages light the Deal Radar entry, the Groq page its own", () => {
  const groups = navGroups({ isAdmin: true, features: {} });
  assert.equal(activeEntry(groups, "/deal-model").to, "/deal-model");
  assert.equal(activeEntry(groups, "/groq").to, "/groq");
  assert.equal(activeEntry(groups, "/project-servers").to, "/project-servers");
});

test("the Groq pool entry is for the admin only", () => {
  assert.ok(!labels(navGroups({ features: {} })).includes("Groq pool"));
  assert.ok(labels(navGroups({ isAdmin: true, features: {} })).includes("Groq pool"));
});

test("Stashr Chat is in Workspace right after Photos and follows its feature flag", () => {
  const ws = navGroups({ features: { photos: true } }).find((g) => g.id === "workspace");
  assert.equal(ws.items[1].to, "/chat");
  assert.ok(!labels(navGroups({ features: { chat: false } })).includes("Chat"));
});


test("All functions directory is always available in the Vault group", () => {
  const groups = navGroups({ features: { smartHome: false, photos: false } });
  const vault = groups.find((g) => g.id === "vault");
  assert.ok(vault.items.some((item) => item.to === "/index" && item.label === "All functions"));
});
