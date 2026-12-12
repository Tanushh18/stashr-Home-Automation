/*
 * Resume intelligence: reads a resume (PDF or DOCX, with Node's own modules only) into plain text and then into a structured,
 * explainable candidate profile: contact details, skills, experience entries (internships kept apart from full-time work),
 * education, certifications and projects.
 *
 *   readResume(buffer, filename) -> { text, lines, kind }              throws .code: unsupported | too_large | empty | corrupt | no_text
 *   parseResume(text)            -> { contact, summary, skills, experience, education, certifications, projects, totals, sections }
 *
 * Nothing is invented: a value the resume does not state is left out (null / []), and every derived total says how it was derived.
 * The PDF reader is the one Stashr already uses for bank statements (utils/pdfRead.js).
 */
const zlib = require("zlib");
const { openPdf, isPdf } = require("../pdfRead");
const { skillsIn, squash, countryOf } = require("./text");

const MAX_BYTES = 5 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code, status: 400 });

/* ───────── PDF: rebuild lines from positioned text ───────── */
function pdfLines(buf) {
    let doc;
    try { doc = openPdf(buf); }
    catch (e) { throw fail(e.code === "password_required" ? "unsupported" : e.code === "no_text" ? "no_text" : "corrupt", e.code === "password_required" ? "The PDF is password protected." : "The PDF could not be read."); }
    const lines = [];
    for (const p of doc.pages || []) {
        const rows = new Map();
        for (const it of p.items || []) {
            const y = Math.round(it.y);
            // Items within 2 units of height share a line (superscripts, mixed fonts).
            let key = y;
            for (const k of rows.keys()) if (Math.abs(k - y) <= 2) { key = k; break; }
            if (!rows.has(key)) rows.set(key, []);
            rows.get(key).push(it);
        }
        for (const y of [...rows.keys()].sort((a, b) => b - a)) {
            const items = rows.get(y).sort((a, b) => a.x - b.x);
            let s = "", lastEnd = null;
            for (const it of items) {
                const gap = lastEnd === null ? 0 : it.x - lastEnd;
                s += (s && gap > (it.size || 10) * 2.5 ? "  " : s && gap > 0.5 ? " " : "") + it.text;
                lastEnd = it.x2 ?? it.x;
            }
            const line = s.replace(/[ \t]{3,}/g, "  ").trim();
            if (line) lines.push(line);
        }
    }
    return lines;
}

/* ───────── DOCX: a minimal ZIP reader for word/document.xml ───────── */
function zipEntry(buf, wanted) {
    // End of central directory: signature 0x06054b50, searched backwards (a comment may follow it).
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw fail("corrupt", "The DOCX file is damaged (no ZIP directory).");
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    for (let n = 0; n < count && p + 46 <= buf.length; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw fail("corrupt", "The DOCX file is damaged (bad directory entry).");
        const method = buf.readUInt16LE(p + 10);
        const csize = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42);
        const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
        if (name === wanted) {
            if (buf.readUInt32LE(local) !== 0x04034b50) throw fail("corrupt", "The DOCX file is damaged (bad local header).");
            const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
            const data = buf.slice(start, start + csize);
            if (method === 0) return data;
            if (method === 8) { try { return zlib.inflateRawSync(data); } catch { throw fail("corrupt", "The DOCX file is damaged (cannot inflate)."); } }
            throw fail("unsupported", "The DOCX file uses an unsupported compression.");
        }
        p += 46 + nameLen + extraLen + commentLen;
    }
    return null;
}
function docxLines(buf) {
    if (buf.readUInt32LE(0) !== 0x04034b50) throw fail("corrupt", "The DOCX file is not a ZIP archive.");
    const xml = zipEntry(buf, "word/document.xml");
    if (!xml) throw fail("corrupt", "The DOCX file has no document body.");
    const s = xml.toString("utf8");
    const lines = [];
    for (const para of s.split(/<\/w:p>/)) {
        const parts = [];
        const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g;
        let m;
        while ((m = re.exec(para))) parts.push(m[1] !== undefined ? m[1] : m[0] === "<w:tab/>" ? "  " : "\n");
        const text = parts.join("").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'");
        for (const l of text.split("\n")) if (l.trim()) lines.push(l.trim());
    }
    return lines;
}

/** -> { kind, lines, text }. */
function readResume(buf, filename = "") {
    if (!Buffer.isBuffer(buf)) throw fail("corrupt", "No file data.");
    if (!buf.length) throw fail("empty", "The file is empty.");
    if (buf.length > MAX_BYTES) throw fail("too_large", "The file is larger than 5 MB.");
    const lowerName = String(filename).toLowerCase();
    let kind, lines;
    if (isPdf(buf) || lowerName.endsWith(".pdf")) { kind = "pdf"; if (!isPdf(buf)) throw fail("corrupt", "The file is named .pdf but is not a PDF."); lines = pdfLines(buf); }
    else if (lowerName.endsWith(".docx") || buf.readUInt32LE(0) === 0x04034b50) { kind = "docx"; lines = docxLines(buf); }
    else throw fail("unsupported", "Only PDF and DOCX resumes are supported.");
    const text = lines.join("\n").trim();
    if (text.replace(/\s/g, "").length < 40) throw fail("no_text", "No readable text was found (a scanned resume needs OCR first).");
    return { kind, lines, text };
}

/* ───────── structure ───────── */
const SECTION_RE = [
    ["summary", /^(summary|profile|professional summary|objective|about me|career objective)$/i],
    ["experience", /^(experience|work experience|professional experience|employment|employment history|internships?|work history)$/i],
    ["projects", /^(projects|personal projects|academic projects|key projects)$/i],
    ["education", /^(education|academics|academic background|qualifications)$/i],
    ["skills", /^(skills|technical skills|key skills|core skills|technologies|tech stack|skills & tools|skills and tools)$/i],
    ["certifications", /^(certifications?|certificates|licenses( & certifications)?|courses)$/i],
    ["achievements", /^(achievements|awards|honou?rs|accomplishments)$/i]
];
function sectionsOf(lines) {
    const out = { header: [] };
    let cur = "header";
    for (const l of lines) {
        const t = l.replace(/[:•|]+$/, "").trim();
        const hit = t.length <= 40 && SECTION_RE.find(([, re]) => re.test(t));
        if (hit) { cur = hit[0]; out[cur] = out[cur] || []; continue; }
        (out[cur] = out[cur] || []).push(l);
    }
    return out;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const RANGE_RE = new RegExp(`${MONTH_RE}\\s*(\\d{4})\\s*(?:-|–|—|to)\\s*(?:(present|current|now|till date|ongoing)|${MONTH_RE}\\s*(\\d{4}))`, "i");
const monthIndex = (m) => MONTHS[String(m).toLowerCase().slice(0, String(m).toLowerCase().startsWith("sept") ? 4 : 3)] ?? MONTHS[String(m).toLowerCase().slice(0, 3)];

/** "June 2025 – Aug 2025" -> { start: "2025-06", end: "2025-08" | null (present), months } (inclusive of both months). */
function rangeOf(line, now = new Date()) {
    const m = RANGE_RE.exec(line);
    if (!m) return null;
    const sy = Number(m[2]), sm = monthIndex(m[1]);
    const present = Boolean(m[3]);
    const ey = present ? now.getUTCFullYear() : Number(m[5]);
    const em = present ? now.getUTCMonth() : monthIndex(m[4]);
    if (!Number.isFinite(sy) || !Number.isFinite(ey) || sm === undefined || em === undefined) return null;
    const months = Math.max(0, (ey - sy) * 12 + (em - sm) + 1);
    const pad = (n) => String(n + 1).padStart(2, "0");
    return { start: `${sy}-${pad(sm)}`, end: present ? null : `${ey}-${pad(em)}`, current: present, months, text: m[0] };
}

const INTERN_RE = /\b(intern|internship|trainee|apprentice)\b/i;
function experienceOf(lines, now) {
    const out = [];
    let cur = null;
    for (const l of lines || []) {
        const r = rangeOf(l, now);
        if (r) {
            const head = squash(l.replace(r.text, "")).replace(/[,|–—-]\s*$/, "").trim();
            // "Backend Developer — CashKaro" / "Backend Developer at CashKaro" / "CashKaro | Backend Developer"
            const parts = head.split(/\s+(?:—|–|-|\||@|at)\s+/);
            const title = squash(parts[0] || head), company = squash(parts.slice(1).join(" ")) || "";
            cur = { title, company, start: r.start, end: r.end, current: r.current, months: r.months, type: INTERN_RE.test(title) ? "internship" : "full_time", location: "", bullets: [], stipend: "" };
            out.push(cur);
            continue;
        }
        if (!cur) continue;
        if (/^[•\-*▪◦]/.test(l)) cur.bullets.push(l.replace(/^[•\-*▪◦]\s*/, "").trim());
        else if (/stipend|salary|ctc/i.test(l)) cur.stipend = l.trim();
        else if (!cur.location && l.length < 60 && /,|remote/i.test(l)) cur.location = l.trim();
        else if (cur.bullets.length) cur.bullets[cur.bullets.length - 1] += " " + l.trim();
    }
    for (const e of out) e.skills = skillsIn([e.title, ...e.bullets].join(" "));
    return out;
}

function educationOf(lines) {
    const out = [];
    for (const l of lines || []) {
        const cg = /(cgpa|gpa)\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?/i.exec(l);
        const pct = /(\d{2}(?:\.\d+)?)\s*%/.exec(l);
        const degree = /\b(b\.?\s?tech|b\.?e\.?|bachelor[^,—–-]*|m\.?\s?tech|master[^,—–-]*|mba|bsc|b\.sc|msc|m\.sc|bca|mca|ph\.?d|class\s+(?:x|xii|10|12)(?:th)?|diploma)\b/i.exec(l);
        if (!degree && !cg && !pct) continue;
        const [inst] = l.split(/\s+(?:—|–|-|\|)\s+/);
        out.push({
            line: squash(l).slice(0, 200),
            institution: degree && inst && !inst.toLowerCase().includes(degree[0].toLowerCase()) ? squash(inst) : squash(l.split(/\s{2,}|\s+(?:—|–|\|)\s+/)[0]),
            degree: degree ? squash(degree[0]) : "",
            cgpa: cg ? Number(cg[2]) : null, cgpaScale: cg && cg[3] ? Number(cg[3]) : null,
            percent: pct && !cg ? Number(pct[1]) : null
        });
    }
    return out;
}

function certificationsOf(lines) {
    return (lines || []).map((l) => squash(l.replace(/^[•\-*]\s*/, "")))
        .filter((l) => l.length > 4)
        .map((l) => {
            const md = new RegExp(`${MONTH_RE}\\s*\\d{4}$`, "i").exec(l);
            const yd = md ? null : /[(\s,–-]\(?((?:19|20)\d{2})\)?$/.exec(l);
            const d = md || yd;
            const code = /\(([A-Z]{2,4}-\d{2,4})\)/.exec(l);
            const date = md ? md[0].trim() : yd ? yd[1] : "";
            return { name: squash((d ? l.slice(0, d.index) : l).replace(/[\s,(–-]+$/, "")), date, code: code ? code[1] : "" };
        });
}

function projectsOf(lines) {
    const out = [];
    let cur = null;
    for (const l of lines || []) {
        if (/^[•\-*▪◦]/.test(l)) { if (cur) cur.bullets.push(l.replace(/^[•\-*▪◦]\s*/, "").trim()); continue; }
        const looksStack = (l.match(/,/g) || []).length >= 2 && skillsIn(l).length >= 2 && l.length < 140;
        if (cur && looksStack && !cur.stack) { cur.stack = squash(l); continue; }
        if (l.length < 110) {
            // "Name | React, Node.js" or "Name — React, Node.js": the part after the bar is the stack when it names skills.
            const [name, ...rest] = l.split(/\s+[|—–]\s+/);
            const tail = rest.join(", ");
            const stack = tail && skillsIn(tail).length ? squash(tail) : "";
            cur = { name: squash((stack ? name : l).replace(/\s+(live demo|github|demo|link)\s*$/i, "")), stack, bullets: [] }; out.push(cur);
        }
        else if (cur) cur.bullets.push(l.trim());
    }
    for (const p of out) p.skills = skillsIn([p.name, p.stack, ...p.bullets].join(" "));
    return out.filter((p) => p.name && (p.bullets.length || p.stack));
}

function contactOf(headerLines, allText) {
    const head = (headerLines || []).join("\n");
    const email = (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(allText) || [])[0] || "";
    // A phone number: 10 to 13 digits, with spaces, dashes, dots or brackets between groups ("+91 98765 43210", "(987) 654-3210").
    const phoneM = [...head.replace(email, "").matchAll(/\+?\d[\d\s().-]{8,18}\d/g)].map((m) => m[0]).find((x) => { const n = x.replace(/\D/g, "").length; return n >= 10 && n <= 13 && !/^\d{4}\s*[-–]\s*\d{4}$/.test(x.trim()); });
    const phone = phoneM ? phoneM.replace(/[^\d+]/g, "") : "";
    const links = [...allText.matchAll(/https?:\/\/[^\s,)]+/g)].map((m) => m[0]);
    const linkedin = links.find((l) => /linkedin\.com\/in\//i.test(l)) || "";
    const github = links.find((l) => /github\.com\//i.test(l)) || "";
    const name = squash((headerLines || [])[0] || "");
    let location = "";
    for (const l of headerLines || []) {
        const piece = l.split(/\s*[•|]\s*/).find((x) => /,/.test(x) && !/@/.test(x) && !/\d{5,}/.test(x) && countryOf(x));
        if (piece) { location = squash(piece); break; }
    }
    const nameParts = name.split(" ").filter(Boolean);
    return { name: /\d|@/.test(name) ? "" : name, firstName: nameParts.length >= 2 ? nameParts[0] : "", lastName: nameParts.length >= 2 ? nameParts.slice(1).join(" ") : "", email, phone, location, country: countryOf(location), linkedin, github, otherLinks: links.filter((l) => l !== linkedin && l !== github).slice(0, 5) };
}

/** The structured profile of one resume text. `now` decides what "Present" means (tests pass a fixed date). */
function parseResume(text, { now = new Date() } = {}) {
    const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const sec = sectionsOf(lines);
    const experience = experienceOf(sec.experience, now);
    // Coursework names subjects studied, not skills used: kept apart so a course never counts as hands-on experience.
    const isCourse = (l) => /^[•\-*\s]*(relevant )?course ?work\b|^[•\-*\s]*courses?\s*:/i.test(l);
    const skillsSection = (sec.skills || []).filter((l) => !isCourse(l)).join("\n");
    const listedSkills = skillsIn(skillsSection);
    const courseSkills = skillsIn(lines.filter(isCourse).join("\n"));
    const usedSkills = skillsIn(lines.filter((l) => !isCourse(l)).join("\n"));
    const fullTimeMonths = experience.filter((e) => e.type === "full_time").reduce((a, e) => a + e.months, 0);
    const internshipMonths = experience.filter((e) => e.type === "internship").reduce((a, e) => a + e.months, 0);
    const headline = (sec.header || [])[1] && !/@|\d{6,}/.test(sec.header[1]) ? squash(sec.header[1]) : "";
    return {
        contact: contactOf(sec.header, lines.join("\n")),
        headline,
        summary: squash((sec.summary || []).join(" ")) || squash((sec.header || []).slice(3).join(" ")).slice(0, 1200),
        skills: { listed: listedSkills, mentioned: usedSkills.filter((s) => !listedSkills.includes(s)), coursework: courseSkills.filter((s) => !listedSkills.includes(s) && !usedSkills.includes(s)), all: [...new Set([...listedSkills, ...usedSkills])] },
        experience,
        education: educationOf(sec.education),
        certifications: certificationsOf(sec.certifications),
        projects: projectsOf(sec.projects),
        totals: {
            fullTimeMonths, internshipMonths,
            fullTimeYears: Math.round((fullTimeMonths / 12) * 10) / 10,
            internshipYears: Math.round((internshipMonths / 12) * 10) / 10,
            note: "Full-time and internship months are counted separately from the resume's date ranges; they are never added together as professional experience."
        },
        sections: Object.fromEntries(Object.entries(sec).map(([k, v]) => [k, v.length]))
    };
}

module.exports = { readResume, parseResume, rangeOf, sectionsOf, docxLines, MAX_BYTES };
