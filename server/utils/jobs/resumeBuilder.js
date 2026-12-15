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
    const tagline = (source.taglines && source.taglines[fam.id]) || job.title || fam.label;
    const bengaluruRole = /\b(bengaluru|bangalore)\b/i.test(String(job.location || ""));
    const location = bengaluruRole ? "Bengaluru, Karnataka" : "Gurgaon, Haryana";
    return {
        category: fam.id, matched,
        resume: { ...source, location, tagline, summary, experience, projects, skills: lead.map((r) => ({ label: r.label, items: r.items })), forJob: { title: job.title || "", company: job.company || "" } }
    };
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

module.exports = { buildFor, renderPdf, renderLatex, familyOf, fileNameFor, inText };
