/*
 * Which server addresses each Stashr app ships with. This mirrors the lists inside the apps and the website, so the
 * Server Manager page can show them next to what the servers really see. When an app's list changes, change it here too
 * (tests/serverManager.test.js checks the Oracle address against the real files when they are present).
 */
const RENDER = [
    "https://password-manager-server-xxdr.onrender.com",
    "https://password-manager-server-g305.onrender.com",
    "https://password-manager-server-10od.onrender.com",
    "https://stashr-home-automation.onrender.com",
    "https://stashr-home-automation-gk9p.onrender.com"
];
const ORACLE = "https://api.130-210-11-74.sslip.io";
const WEB_STANDBY = "https://stashr-home-automation-eore.onrender.com";
const FULL = [...RENDER, ORACLE];

const APPS = [
    { key: "stashr", label: "Stashr (Android app)", kind: "stashr", release: "android", urls: FULL, note: "Also refreshes its list from the Stashr registry on start." },
    { key: "web", label: "Website", kind: "web", urls: [...FULL, WEB_STANDBY], note: "stashr.tanush.qd.je and the Render site. Adds the registry list on start." },
    { key: "hub", label: "Stashr Hub", kind: "native", release: "hub", urls: FULL, rollout: "hub" },
    { key: "tv", label: "Stashr TV", kind: "native", release: "tv", urls: FULL, rollout: "tv" },
    { key: "cast", label: "Stashr Cast", kind: "native", release: "cast", urls: FULL },
    { key: "where", label: "Stashr Location", kind: "native", release: "where", urls: [], rollout: "where", note: "No built-in list: it finds the server through Hub or the registry." },
    { key: "launcher", label: "Stashr Launcher", kind: "native", release: "launcher", urls: [], note: "No built-in server list." },
    { key: "extension", label: "Browser extension", kind: "extension", urls: ["https://password-manager-server-g305.onrender.com", "https://password-manager-server-xxdr.onrender.com"], note: "Only these two. Needs a new extension build to add more." }
];

const origin = (u) => { try { return new URL(u).origin; } catch (e) { return ""; } };

/** Every distinct server address any app ships with, plus the extra ones given (the registry list). */
const knownServers = (extra = []) => [...new Set([...APPS.flatMap((a) => a.urls), ...extra].map(origin).filter(Boolean))];

module.exports = { APPS, ORACLE, knownServers };
