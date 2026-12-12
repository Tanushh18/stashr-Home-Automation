/*
 * Browser sessions: one fresh, isolated Chromium context per application (no saved cookies, no shared profile, nothing persisted
 * between applications), with downloads off and no debugging port. Playwright's own Chromium build is used.
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

export interface Session { browser: Browser; context: BrowserContext; page: Page; close(): Promise<void> }

export async function openSession({ headless = true, slowMo = 0, navigationTimeoutMs = 45000 } = {}): Promise<Session> {
    const browser = await chromium.launch({ headless, slowMo, args: ["--disable-features=Translate,AutofillServerCommunication", "--no-default-browser-check"] });
    const context = await browser.newContext({
        acceptDownloads: false,
        viewport: { width: 1366, height: 900 },
        locale: "en-US",
        timezoneId: "Asia/Kolkata"
    });
    // Scripts sent to the page by the TypeScript runner may reference esbuild's name helper; make it a no-op in the page.
    await context.addInitScript({ content: "globalThis.__name = globalThis.__name || ((f) => f);" });
    context.setDefaultNavigationTimeout(navigationTimeoutMs);
    context.setDefaultTimeout(15000);
    const page = await context.newPage();
    return { browser, context, page, async close() { await context.close().catch(() => {}); await browser.close().catch(() => {}); } };
}
