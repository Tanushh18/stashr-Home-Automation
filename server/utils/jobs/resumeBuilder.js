/*
 * A resume written for one job opening, from your own resume data (never invented):
 *
 *   source   the structured resume you saved (JobAutopilotSettings.resumeSource, set with PUT /jobs/resume-source). Only YOUR
 *            facts live in it: contact line, summaries, experience, projects, education, skill rows, certificates.
 *   tailor   for a job (title, company, description): the role family, the skills the posting names that you really have (they go
 *            first in their rows and into the summary), projects and bullets ordered by how much they match the posting.
 *            A skill that is not in your source is never added; nothing is reworded beyond choosing the summary for the role.
 *   render   a one-page PDF (pdfkit, same look as the LaTeX resume) and the matching LaTeX source.
 *
 * buildFor(source, job) -> { resume, category, matched }          pure
 * renderPdf(resume)     -> Promise<Buffer>
 * renderLatex(resume)   -> string
 */
const PDFDocument = require("pdfkit");

const ACCENT = "#1C4E8C", BODY = "#262626", MUTED = "#5F5F5F";
const esc = (s) => String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const low = (s) => String(s || "").toLowerCase();
const has = (text, term) => new RegExp(`(^|[^a-z0-9+#])${esc(low(term))}([^a-z0-9+#]|$)`).test(text);

/** Other ways a posting writes a skill you list. */
const ALIASES = {
    "node.js": ["nodejs", "node js", "node"], "express.js": ["express", "expressjs"], "react.js": ["react", "reactjs"], postgresql: ["postgres"],
    "scikit-learn": ["sklearn", "scikit learn"], llms: ["llm", "large language models", "large language model"], "rest apis": ["rest api", "restful", "rest", "apis", "api"],
    "microsoft azure": ["azure"], "power bi": ["powerbi"], "machine learning": ["ml"], javascript: ["js"], "generative ai": ["genai", "gen ai"],
    "data structures": ["dsa", "data structures and algorithms"], eda: ["exploratory data analysis"], "ci/cd": ["cicd", "ci cd"]
};
const namesOf = (item) => [low(item), ...(ALIASES[low(item)] || [])];
const inText = (text, item) => namesOf(item).some((n) => has(text, n));

const FAMILIES = [
    { id: "cloud-infra", label: "Cloud & Infrastructure Engineer", re: /\b(azure|cloud|infrastructure|devops|site reliability|sre|windows server|active directory|entra id|cloud administrator|cloud support|systems? administrator|network administrator|identity and access|iam|virtuali[sz]ation|vmware|terraform|kubernetes|linux administrator|cloud operations|platform engineer|platform engineering)\b/g },
    { id: "ai-ml", label: "AI/ML Engineer", re: /\b(ai|a\.i\.|ml|machine learning|deep learning|llm|genai|generative|nlp|computer vision|data scientist|mlops|rag|neural)\b/g },
    { id: "data", label: "Data Analyst", re: /\b(data analyst|analytics|analyst|business intelligence|bi|power bi|tableau|reporting|dashboards?|sql|data engineer)\b/g },
    { id: "backend", label: "Backend Developer", re: /\b(backend|back-end|back end|python|node|node\.js|api|apis|microservices?|django|flask|express|server[- ]side|software (engineer|developer)|full[- ]?stack|developer)\b/g }
];
/** The role family a posting is about; the title counts three times as much as the description. */
function familyOf(title, description) {
    const t = low(title), d = low(description).slice(0, 6000);
    const score = (f) => (t.match(f.re) || []).length * 5 + (d.match(f.re) || []).length;
    const best = FAMILIES.map((f) => ({ f, n: score(f) })).sort((a, b) => b.n - a.n)[0];
    return best.n > 0 ? best.f : (FAMILIES.find((f) => f.id === "backend") || FAMILIES[FAMILIES.length - 1]);
}

function buildFor(source, job = {}) {
    const text = low([job.title, job.title, job.title, job.description].filter(Boolean).join(" \n ")).slice(0, 12000);
    const fam = familyOf(job.title, job.description);
    const skillRows = (source.skills || []).map((row) => {
        const hit = (row.items || []).filter((i) => inText(text, i));
        return { label: row.label, items: [...hit, ...(row.items || []).filter((i) => !hit.includes(i))], hits: hit.length };
    });
    const matched = [...new Set(skillRows.flatMap((r) => r.items.slice(0, r.hits)))];
    const jobTerms = ["azure", "cloud", "infrastructure", "devops", "windows server", "active directory", "entra id", "linux", "networking", "iam", "terraform", "kubernetes", "docker", "aws", "gcp", "platform engineering", "site reliability", "sre"]
        .filter((term) => has(text, term));
    const rankTerms = [...new Set([...matched, ...jobTerms])];
    const textScore = (...parts) => {
        const p = low(parts.flat().join(" "));
        return rankTerms.filter((term) => namesOf(term).some((n) => has(p, n))).length;
    };
    const projects = [...(source.projects || [])].map((p, i) => ({ p, i, n: textScore(p.title, p.stack, p.bullets || []) })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.p);
    const experience = (source.experience || []).map((e) => ({ ...e, bullets: [...(e.bullets || [])].map((b, i) => ({ b, i, n: textScore(b) })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.b) }));
    const summaries = source.summaries || {};
    let summary = String(summaries[fam.id] || "").trim();
    if (!summary) {
        const fallback = String(summaries.default || source.summary || "").trim();
        if (fallback && familyOf("", fallback).id === fam.id) summary = fallback;
    }
    if (!summary && matched.length) {
        summary = "Relevant skills already listed on this resume: " + matched.slice(0, 6).join(", ") + ".";
    }
    const relevantProjects = projects.slice(0, 2).map((p) => p.title || p.name || "").filter(Boolean);
    if (!summary && relevantProjects.length) summary = "Related projects already listed on this resume: " + relevantProjects.join(", ") + ".";
    const lead = skillRows.filter((r) => r.hits).sort((a, b) => b.hits - a.hits).concat(skillRows.filter((r) => !r.hits));
    // The headline may take the posting's title only when it claims no level you do not hold (never senior / lead / manager ...); else your own tagline for the role family.
    // The posting's role name only: "Software Engineer, Consumer Health" / "Analyst | UK | Remote" / "Engineer (m/w/d)" -> "Software Engineer" / "Analyst" / "Engineer".
    const roleName = String(job.title || "").split(/\s*[|,;:–—]\s*|\s+-\s+/)[0].replace(/\s*[([].*$/, "").replace(/\s+/g, " ").trim();
    const plainTitle = roleName && roleName.length >= 4 && roleName.length <= 60 && !/\b(senior|sr\.?|lead|principal|staff|manager|director|head|architect|vp|chief|president|distinguished|fellow|intern(ship)?)\b/i.test(roleName);
    const tagline = plainTitle ? roleName : ((source.taglines && source.taglines[fam.id]) || fam.label);
    const bengaluruRole = /\b(bengaluru|bangalore)\b/i.test(String(job.location || ""));
    const location = (bengaluruRole && source.altLocation) || source.location || "";
    return {
        category: fam.id, matched,
        resume: { ...source, location, tagline, summary, experience, projects, skills: lead.map((r) => ({ label: r.label, items: r.items })), forJob: { title: job.title || "", company: job.company || "" } }
    };
}

/* ───────── LLM tailoring (Groq / local), checked against your own facts ───────── */
const STOPWORDS = new Set("a an and or the of to in on for with by at as is are was were be been being this that these those it its into from using use used over under about across per via while who which what when where how also more most than then their there they them we our your you he she his her i me my can will would should could may might not no yes all any each both other such own same so too very just only one two three first new well strong based focused skilled experienced engineer developer analyst intern candidate role team teams work working building build built develop developing developed design designing designed deliver delivering data systems system solutions solution software applications application projects project learning machine skills".split(/\s+/));
const corpusOf = (source) => low(JSON.stringify(source));
/** True when `text` makes no claim that is not in your resume: no new number, no new name or tool, no first person. */
function summaryIsTruthful(text, source, job = {}) {
    const t = String(text || "").trim();
    if (t.length < 40 || t.length > 520 || /\b(I|I'm|my|me)\b/.test(t)) return false;
    const corpus = corpusOf(source), extra = low([job.title, job.company].join(" "));
    for (const n of t.match(/\d+(?:[.,]\d+)?\+?/g) || []) if (!corpus.includes(n.replace(/\+$/, ""))) return false;
    for (const raw of t.match(/[A-Za-z][A-Za-z0-9.+#/-]*/g) || []) {
        const w = raw.replace(/[.\-/]+$/, ""), l = low(w);
        if (STOPWORDS.has(l) || l.length < 3) continue;
        const special = /[A-Z]/.test(w.slice(1)) || /[.+#/0-9]/.test(w) || /^[A-Z]/.test(w);
        if (!special) continue;                                   // plain lower-case words are wording, not claims
        if (corpus.includes(l) || extra.includes(l)) continue;
        if (namesOf(l).some((n) => corpus.includes(n))) continue;
        return false;
    }
    return true;
}
/** The model's choices, kept only where they are true to your resume. -> { summary?, skills?, projects? } */
function acceptTailoring(source, job, out) {
    const res = {};
    if (out && typeof out.summary === "string" && summaryIsTruthful(out.summary, source, job)) res.summary = out.summary.trim();
    if (out && out.skills && typeof out.skills === "object") {
        const rows = {};
        for (const row of source.skills || []) {
            const asked = Array.isArray(out.skills[row.label]) ? out.skills[row.label] : null;
            if (!asked) continue;
            const own = new Map((row.items || []).map((i) => [low(i), i]));
            const first = [...new Set(asked.map((i) => own.get(low(i))).filter(Boolean))];
            if (first.length) rows[row.label] = [...first, ...(row.items || []).filter((i) => !first.includes(i))];
        }
        if (Object.keys(rows).length) res.skills = rows;
    }
    if (out && Array.isArray(out.projects)) {
        const titles = (source.projects || []).map((p) => p.title || p.name || "");
        const order = [...new Set(out.projects.map((t) => titles.find((x) => low(x) === low(t))).filter(Boolean))];
        if (order.length) res.projects = [...order, ...titles.filter((t) => !order.includes(t))];
    }
    return res;
}
/**
 * buildFor, then the model (Groq first, local second) picks the summary wording, skill order and project order for this posting.
 * Whatever it returns is checked against your resume (acceptTailoring); anything untrue is dropped and the rule-based choice stays.
 */
async function buildForAI(source, job = {}, { run = null, chain = ["groq", "local"] } = {}) {
    const base = buildFor(source, job);
    try {
        const call = run || require("./aiOrchestrator").run;
        // What leaves the server: skills, project titles and stacks, the wording of the summary and of the experience bullets, with every
        // identifying value removed (name, e-mail, phone, links, place, employers, schools). No employer, school, contact or place is sent.
        const priv = [source.name, source.email, source.phone, source.location, source.altLocation, ...Object.values(source.links || {}).flat?.() || [], ...(source.experience || []).flatMap((e) => [e.org, e.company, e.title]), source.education && source.education.title, source.education && source.education.school, source.education && source.education.institute]
            .flatMap((v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).filter((x) => typeof x === "string") : [])).flatMap((v) => [v, ...v.split(/[,\n]| {2,}/), ...(v === source.name ? v.split(/\s+/) : [])]).map((v) => v.trim()).filter((v) => v.length >= 3 && !/^(india|the|and|for)$/i.test(v)).sort((x, y) => y.length - x.length);
        const scrub = (t) => {
            let out = String(t == null ? "" : t);
            for (const v of priv) out = out.split(v).join("").split(v.toLowerCase()).join("");
            return out.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "").replace(/\b(?:\+?\d[\d ()-]{8,}\d)\b/g, "").replace(/https?:\/\/\S+/gi, "").replace(/\s{2,}/g, " ").trim();
        };
        const facts = { summaries: Object.fromEntries(Object.entries(source.summaries || { default: source.summary || "" }).map(([k, v]) => [k, scrub(v)])), skills: (source.skills || []).map((r) => ({ label: r.label, items: r.items })), projects: (source.projects || []).map((p) => ({ title: p.title || p.name, stack: p.stack, bullets: (p.bullets || []).map(scrub) })), experience: (source.experience || []).map((e) => ({ bullets: (e.bullets || []).map(scrub) })) };
        const r = await call("tailor_resume", {
            system: "You tailor a resume to one job posting WITHOUT inventing anything. Use ONLY the candidate facts given. Return JSON {\"summary\": string (2-3 sentences, at most 420 characters, third person without pronouns, mention only skills, tools, projects and numbers that appear in the facts), \"skills\": {\"<row label>\": [skill names from that row, the ones the posting wants first]}, \"projects\": [project titles, most relevant first]}. Never add a skill, employer, number, degree, title or years of experience that is not in the facts.",
            input: `Candidate facts (trusted): ${JSON.stringify(facts)}\nJob title: ${job.title || ""}\nCompany: ${job.company || ""}`,
            untrusted: String(job.description || "").slice(0, 6000) || `${job.title || ""} at ${job.company || ""}`,
            validate: (d) => (d && (typeof d.summary === "string" || d.skills || d.projects) ? true : "no tailoring"),
            chain
        });
        if (!r.ok) return { ...base, ai: false };
        const ok = acceptTailoring(source, job, r.data);
        if (!Object.keys(ok).length) return { ...base, ai: false };
        const resume = { ...base.resume };
        if (ok.summary) resume.summary = ok.summary;
        if (ok.skills) resume.skills = resume.skills.map((row) => ({ label: row.label, items: ok.skills[row.label] || row.items }));
        if (ok.projects) { const at = (p) => ok.projects.indexOf(p.title || p.name || ""); resume.projects = [...resume.projects].sort((a, b) => (at(a) < 0 ? 99 : at(a)) - (at(b) < 0 ? 99 : at(b))); }
        return { ...base, resume, ai: true, provider: r.provider };
    } catch { return { ...base, ai: false }; }
}

/* ───────── PDF ───────── */
function drawPdf(resume, size) {
    const doc = new PDFDocument({ size: "LETTER", margins: { top: 32, bottom: 32, left: 40, right: 40 }, info: { Title: `${resume.name} — Resume`, Author: resume.name } });
    const chunks = []; let pages = 1;
    doc.on("data", (c) => chunks.push(c)); doc.on("pageAdded", () => { pages++; });
    const W = doc.page.width - 80, L = 40;
    const small = size - 1.5;
    const link = (txt, url, opts = {}) => doc.fillColor(ACCENT).text(txt, { ...opts, link: url, underline: false });
    // header
    doc.font("Helvetica-Bold").fontSize(size + 11.5).fillColor(ACCENT).text(resume.name, { align: "center" });
    doc.moveDown(0.15).font("Helvetica").fontSize(small).fillColor(BODY).text(resume.tagline || "", { align: "center" });
    doc.moveDown(0.25).fontSize(small).text([resume.location, resume.phone, resume.email].filter(Boolean).join("   •   "), { align: "center" });
    if ((resume.links || []).length) {
        doc.moveDown(0.15);
        const labels = resume.links.map((l) => l.label), total = labels.join("   •   ");
        doc.font("Helvetica-Bold").fontSize(small);
        let x = L + (W - doc.widthOfString(total)) / 2; const y = doc.y;
        resume.links.forEach((l, i) => {
            doc.fillColor(ACCENT).text(l.label, x, y, { link: l.url, lineBreak: false });
            x += doc.widthOfString(l.label);
            if (i < resume.links.length - 1) { doc.fillColor(BODY).font("Helvetica").text("   •   ", x, y, { lineBreak: false }); x += doc.widthOfString("   •   "); doc.font("Helvetica-Bold"); }
        });
        doc.text("", L, y + small + 3);
    }
    doc.moveDown(0.3);
    doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(1.5).strokeColor(ACCENT).stroke(); doc.moveDown(0.45);
    const section = (t) => {
        doc.moveDown(0.5).font("Helvetica-Bold").fontSize(size + 0.5).fillColor(ACCENT).text(t.toUpperCase(), L, doc.y);
        doc.moveDown(0.1); doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(1).strokeColor(ACCENT).stroke(); doc.moveDown(0.3);
    };
    const row = (left, right, o = {}) => {
        const y = doc.y;
        doc.font(o.leftFont || "Helvetica-Bold").fontSize(o.size || size).fillColor(o.leftColor || BODY);
        const rw = right ? doc.widthOfString(right.text || right) + 4 : 0;
        doc.text(left, L, y, { width: W - rw, lineBreak: true });
        const bottom = doc.y;
        if (right) {
            const r = typeof right === "string" ? { text: right } : right;
            doc.font("Helvetica-Bold").fontSize(o.size || size).fillColor(r.url ? ACCENT : BODY).text(r.text, L + W - rw, y, { width: rw, align: "right", lineBreak: false, link: r.url });
        }
        doc.y = bottom; doc.x = L;
    };
    const sub = (a, b) => { if (!a && !b) return; row(a || "", b || "", { leftFont: "Helvetica-Oblique", leftColor: MUTED, size: small }); };
    const bullets = (list) => (list || []).forEach((b) => {
        const y = doc.y; doc.font("Helvetica").fontSize(size).fillColor(ACCENT).text("•", L + 2, y, { lineBreak: false });
        doc.fillColor(BODY).text(b, L + 14, y, { width: W - 14 }); doc.moveDown(0.1);
    });
    if (resume.summary) { doc.font("Helvetica").fontSize(size).fillColor(BODY).text(resume.summary, L, doc.y, { width: W }); }
    if ((resume.experience || []).length) {
        section("Experience");
        resume.experience.forEach((e, i) => { if (i) doc.moveDown(0.35); row(`${e.title} — ${e.org}`, e.date); sub(e.note, ""); bullets(e.bullets); });
    }
    if ((resume.projects || []).length) {
        section("Projects");
        resume.projects.forEach((p, i) => { if (i) doc.moveDown(0.35); row(p.title, p.link ? { text: p.link.label, url: p.link.url } : ""); sub(p.stack, ""); bullets(p.bullets); });
    }
    if (resume.education) {
        const e = resume.education; section("Education");
        row(e.title, e.score); sub(e.place, "");
        if (e.coursework) doc.font("Helvetica").fontSize(small).fillColor(BODY).text(`Coursework: ${e.coursework}`, L, doc.y + 1, { width: W });
        (e.school || []).forEach((s) => { doc.moveDown(0.2); row(s.level, s.score, { size: small }); sub(s.place, ""); });
    }
    if ((resume.skills || []).length) {
        section("Technical Skills");
        resume.skills.forEach((r) => { const y = doc.y; doc.font("Helvetica-Bold").fontSize(size).fillColor(BODY).text(r.label, L, y, { width: 90, lineBreak: false }); doc.font("Helvetica").text(r.items.join(", "), L + 100, y, { width: W - 100 }); doc.moveDown(0.1); });
    }
    if ((resume.certifications || []).length) {
        section("Certifications");
        resume.certifications.forEach((c) => row(c.name, c.date || "", { leftFont: "Helvetica-Bold", leftColor: c.url ? ACCENT : BODY }));
    }
    // certificate names are links
    doc.end();
    return new Promise((resolve) => doc.on("end", () => resolve({ buf: Buffer.concat(chunks), pages })));
}

/** One page: the type size steps down until it fits. */
async function renderPdf(resume) {
    for (const size of [10, 9.5, 9, 8.5, 8]) { const r = await drawPdf(resume, size); if (r.pages === 1 || size === 8) return r.buf; }
}

/* ───────── LaTeX (the same structure as the template you gave) ───────── */
const tex = (s) => String(s || "").replace(/\\/g, "\\textbackslash{}").replace(/([&%$#_{}])/g, "\\$1").replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}")
    .replace(/—/g, "---").replace(/–/g, "--").replace(/•/g, "\\textbullet{}");
function renderLatex(r) {
    const href = (u, t) => `\\href{${u}}{${t}}`;
    const L = [];
    L.push(String.raw`\documentclass[letterpaper,10.5pt]{article}
\usepackage[english]{babel}
\usepackage[top=0.45in, bottom=0.45in, left=0.55in, right=0.55in]{geometry}
\usepackage{enumitem}
\usepackage{helvet}
\renewcommand{\familydefault}{\sfdefault}
\usepackage{xcolor}
\usepackage{array}
\usepackage{tabularx}
\usepackage{microtype}
\definecolor{accent}{RGB}{28, 78, 140}
\definecolor{bodytext}{RGB}{38, 38, 38}
\definecolor{mutedtext}{RGB}{95, 95, 95}
\usepackage[colorlinks=true]{hyperref}
\hypersetup{urlcolor=accent, linkcolor=accent, pdftitle={@@NAME@@ — Resume}}
\pagestyle{empty}\raggedright\color{bodytext}\setlength{\parindent}{0pt}
\setlist[itemize]{leftmargin=1.15em, itemsep=2pt, topsep=3pt, parsep=0pt, partopsep=0pt, label=\textcolor{accent}{\small$\bullet$}}
\newcommand{\resumeSection}[1]{\vspace{8pt}{\normalsize\bfseries\textcolor{accent}{\MakeUppercase{#1}}}\\[2pt]\noindent{\color{accent}\rule{\linewidth}{1pt}}\\[4pt]}
\newcommand{\entryHead}[2]{\noindent\begin{tabularx}{\linewidth}{@{}X r@{}}\textbf{#1} & #2\end{tabularx}\\[1pt]}
\newcommand{\entrySub}[2]{\noindent\begin{tabularx}{\linewidth}{@{}X r@{}}\textit{\small\textcolor{mutedtext}{#1}} & \small\textcolor{mutedtext}{#2}\end{tabularx}\\[1pt]}
\newcommand{\gap}{\vspace{6pt}}
\begin{document}`.replace("@@NAME@@", tex(r.name)));
    L.push(`\\begin{center}\n  {\\Huge\\bfseries\\textcolor{accent}{${tex(r.name)}}}\\\\[4pt]\n  {\\small ${tex(r.tagline)}}\\\\[5pt]`);
    L.push(`  {\\small ${[r.location && tex(r.location), r.phone && tex(r.phone), r.email && href(`mailto:${r.email}`, tex(r.email))].filter(Boolean).join(" \\quad\\textbullet\\quad ")}}\\\\[3pt]`);
    L.push(`  {\\small ${(r.links || []).map((l) => href(l.url, `\\textbf{${tex(l.label)}}`)).join(" \\quad\\textbullet\\quad ")}}\n\\end{center}`);
    L.push("\\vspace{3pt}\n\\noindent{\\color{accent}\\rule{\\linewidth}{1.5pt}}\n\\vspace{5pt}");
    if (r.summary) L.push(`\\noindent\n${tex(r.summary)}`);
    const items = (b) => `\\begin{itemize}\n${(b || []).map((x) => `  \\item ${tex(x)}`).join("\n")}\n\\end{itemize}`;
    if ((r.experience || []).length) { L.push("\\resumeSection{Experience}"); L.push(r.experience.map((e) => `\\entryHead{${tex(e.title)} --- ${tex(e.org)}}{${tex(e.date)}}\n\\entrySub{${tex(e.note)}}{}\n${items(e.bullets)}`).join("\n\\gap\n")); }
    if ((r.projects || []).length) { L.push("\\resumeSection{Projects}"); L.push(r.projects.map((p) => `\\entryHead{${tex(p.title)}}{${p.link ? href(p.link.url, `\\textbf{${tex(p.link.label)}}`) : ""}}\n\\entrySub{${tex(p.stack)}}{}\n${items(p.bullets)}`).join("\n\\gap\n")); }
    if (r.education) {
        const e = r.education; L.push("\\resumeSection{Education}");
        L.push(`\\entryHead{${tex(e.title)}}{\\textbf{${tex(e.score)}}}\n\\entrySub{${tex(e.place)}}{}`);
        if (e.coursework) L.push(`\\vspace{1pt}\n\\noindent{\\small\\textbf{Coursework:} ${tex(e.coursework)}}`);
        if ((e.school || []).length) L.push(`\\vspace{4pt}\n\\noindent\\begin{tabularx}{\\linewidth}{@{} l X r @{}}\n${e.school.map((s) => `  \\textbf{${tex(s.level)}} & \\small\\textcolor{mutedtext}{${tex(s.place)}} & \\textbf{${tex(s.score)}} \\\\`).join("\n")}\n\\end{tabularx}`);
    }
    if ((r.skills || []).length) L.push(`\\resumeSection{Technical Skills}\n\\noindent\\begin{tabularx}{\\linewidth}{@{} >{\\bfseries}l @{\\hspace{0.9em}} X @{}}\n${r.skills.map((s) => `  ${tex(s.label)} & ${tex(s.items.join(", "))} \\\\`).join("\n")}\n\\end{tabularx}`);
    if ((r.certifications || []).length) L.push(`\\resumeSection{Certifications}\n\\noindent\\begin{tabularx}{\\linewidth}{@{} X r @{}}\n${r.certifications.map((c) => `  ${c.url ? href(c.url, `\\textbf{${tex(c.name)}}`) : `\\textbf{${tex(c.name)}}`} & ${tex(c.date)} \\\\`).join("\n")}\n\\end{tabularx}`);
    L.push("\\end{document}");
    return L.join("\n\n") + "\n";
}

/** The file name every portal sees: just your name (Tanush_Chawla.pdf), never the company. Which resume went to which company is kept per application. */
const fileNameFor = (resume) => `${String(resume.name || "Resume").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "Resume"}.pdf`;

module.exports = { buildFor, buildForAI, summaryIsTruthful, acceptTailoring, renderPdf, renderLatex, familyOf, fileNameFor, inText };
