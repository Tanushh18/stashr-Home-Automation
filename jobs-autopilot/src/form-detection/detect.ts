/*
 * Form detection from the worker's side: runs inpage.js in the page (or a frame), then, for custom dropdowns whose options only exist
 * while open (React-Select on Greenhouse, Workday listboxes), opens each one, reads the options and closes it again.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Frame, Page } from "playwright";
import type { DetectedField } from "../core/types.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(here, "inpage.js"), "utf8").trim();

export const sel = (key: string) => `[data-sja-key="${key.replace(/"/g, '\\"')}"]`;

export async function detectFields(target: Page | Frame, root: string | null = null): Promise<DetectedField[]> {
    return target.evaluate(`(${SOURCE})(${JSON.stringify({ root })})`) as Promise<DetectedField[]>;
}

/** Reads the options of a custom dropdown by opening it (no value is chosen) and closing it with Escape. */
export async function readDropdownOptions(page: Page | Frame, f: DetectedField): Promise<string[]> {
    const el = page.locator(sel(f.key)).first();
    try {
        if (f.widget === "react-select") {
            const control = el.locator("xpath=ancestor::*[contains(@class,'select__control')][1]");
            await (await control.count() ? control : el).click({ timeout: 3000 });
        } else await el.click({ timeout: 3000 });
        const opts = page.locator("[role=listbox]:visible [role=option], [data-automation-id=promptOption]:visible, [class*=select__option]:visible");
        await opts.first().waitFor({ timeout: 2500 });
        const texts = (await opts.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
        return [...new Set(texts)].slice(0, 80);
    } catch {
        return [];
    } finally {
        await el.press("Escape").catch(() => {});
        if ("keyboard" in page) await page.keyboard.press("Escape").catch(() => {});
    }
}

/** Detection plus the options of custom dropdowns (only when a field has none yet). */
export async function detectWithOptions(page: Page | Frame, root: string | null = null): Promise<DetectedField[]> {
    const fields = await detectFields(page, root);
    for (const f of fields) {
        if (f.kind === "combobox" && !f.options.length && !f.honeypot && !f.disabled && ["react-select", "workday-listbox", "aria-combobox"].includes(f.widget)) {
            f.options = await readDropdownOptions(page, f);
        }
    }
    return fields;
}
