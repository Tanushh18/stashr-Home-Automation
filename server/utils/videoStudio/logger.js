const recent = [];
let secrets = [];

/** Tokens never reach a log, whatever an error message carries. */
function redact(text) {
    let out = String(text);
    for (const s of secrets) if (s) out = out.split(s).join("[token]");
    return out.replace(/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, "[token]");
}

function write(level, message, extra) {
    const line = redact(`[video] ${level} ${message}${extra ? " " + (extra.stack || extra.message || JSON.stringify(extra)) : ""}`);
    if (level !== "INFO") { recent.push(line.slice(0, 600)); if (recent.length > 50) recent.shift(); }
    if (process.env.LOG_SILENT !== "1") (level === "ERROR" ? console.error : console.log)(line);
}

module.exports = {
    info: (m, e) => write("INFO", m, e), warn: (m, e) => write("WARN", m, e), error: (m, e) => write("ERROR", m, e),
    redact, recent: () => [...recent], protect: (...s) => { secrets = s; }
};
