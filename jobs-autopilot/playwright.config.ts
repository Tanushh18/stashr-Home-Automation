import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "tests",
    timeout: 90_000,
    fullyParallel: false,
    workers: 2,
    reporter: [["list"]],
    use: { baseURL: "http://127.0.0.1:4600", headless: true, viewport: { width: 1366, height: 900 } },
    webServer: { command: "node fixtures/serve.mjs 4600", url: "http://127.0.0.1:4600/generic/apply.html", reuseExistingServer: false, timeout: 20_000 }
});
