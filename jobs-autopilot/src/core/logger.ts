/*
 * A logger that never prints secrets or contact details: tokens (mac_…, gsk_…, Bearer …, long hex), "password=…"-style pairs, email
 * addresses and phone numbers are masked before anything is written. Logs go to stdout and to the run's own log file.
 */
import fs from "node:fs";

const RULES: [RegExp, string][] = [
    [/\bmac_[a-f0-9]{8,}\b/gi, "mac_•••"],
    [/\bgsk_[A-Za-z0-9]{8,}\b/g, "gsk_•••"],
    [/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, "$1-•••"],
    [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer •••"],
    [/\b(password|passwd|pwd|token|secret|api[_-]?key|authorization|cookie)(["'\s:=]+)[^\s"',;]{3,}/gi, "$1$2•••"],
    [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "•••@•••"],
    [/\b[a-f0-9]{40,}\b/gi, "•••hex•••"]
];
const PHONE = /\+?\d[\d\s().-]{8,18}\d/g;

export function redact(input: unknown): string {
    let s = typeof input === "string" ? input : (() => { try { return JSON.stringify(input); } catch { return String(input); } })();
    for (const [re, rep] of RULES) s = s.replace(re, rep);
    // Nine or more digits in one run of digits/spaces/dashes is treated as a phone number (dates and years stay readable).
    return s.replace(PHONE, (m) => (m.replace(/\D/g, "").length >= 9 ? "•••phone•••" : m));
}

export class Logger {
    constructor(private file: string | null = null, private quiet = false) {}
    private write(level: string, msg: string, extra?: unknown) {
        const line = `${new Date().toISOString()} ${level.padEnd(5)} ${redact(msg)}${extra === undefined ? "" : " " + redact(extra)}`;
        if (!this.quiet) (level === "ERROR" ? console.error : console.log)(line);
        if (this.file) { try { fs.appendFileSync(this.file, line + "\n"); } catch { /* the log file is best effort */ } }
    }
    info(msg: string, extra?: unknown) { this.write("INFO", msg, extra); }
    warn(msg: string, extra?: unknown) { this.write("WARN", msg, extra); }
    error(msg: string, extra?: unknown) { this.write("ERROR", msg, extra); }
    child(file: string) { return new Logger(file, this.quiet); }
}

export const log = new Logger(null, process.env.SJA_QUIET === "1");
