const test = require("node:test");
const assert = require("node:assert/strict");
const rb = require("../utils/jobs/resumeBuilder");

const source = {
    name: "Asha Verma", tagline: "Engineer", location: "Pune, India", phone: "+91-9000000000", email: "asha@example.com",
    links: [{ label: "GitHub", url: "https://github.com/example" }],
    summaries: { "ai-ml": "ML practitioner.", data: "Analyst.", backend: "Backend developer.", default: "Engineer." },
    taglines: { "ai-ml": "AI/ML Engineer", data: "Data Analyst", backend: "Backend Developer" },
    experience: [{ title: "Developer", org: "Acme", date: "2026 – Present", note: "", bullets: ["Built dashboards in Power BI.", "Wrote REST APIs in Node.js."] }],
    projects: [{ title: "Dash", stack: "Power BI, SQL", bullets: ["Sales dashboards."] }, { title: "Bot", stack: "Python, LangChain, LLMs", bullets: ["RAG bot."] }],
    education: { title: "B.Tech, CSE", score: "CGPA 8.0", place: "Somewhere", school: [{ level: "Class XII", place: "School", score: "90%" }] },
    skills: [{ label: "Languages", items: ["Python", "SQL", "C++"] }, { label: "ML / AI", items: ["Scikit-learn", "LangChain", "LLMs"] }, { label: "Data", items: ["Pandas", "Power BI"] }],
    certifications: [{ name: "Cert & Co", date: "May 2026", url: "https://example.com/c" }]
};

test("a job gets the summary of its role family and the skills it names first, never skills you lack", () => {
    const ai = rb.buildFor(source, { title: "Generative AI Engineer", company: "X", description: "We use LLMs, LangChain and Rust." });
    assert.equal(ai.category, "ai-ml");
    assert.equal(ai.resume.tagline, "Generative AI Engineer");
    assert.deepEqual(ai.resume.skills[0].label, "ML / AI");           // the row with hits leads
    assert.deepEqual(ai.resume.skills[0].items.slice(0, 2), ["LangChain", "LLMs"]);
    assert.ok(!JSON.stringify(ai.resume).includes("Rust"));          // a skill that is not yours is never added
    assert.equal(ai.resume.projects[0].title, "Bot");                  // the matching project first
    const data = rb.buildFor(source, { title: "Data Analyst", company: "Y", description: "Power BI and SQL reporting" });
    assert.equal(data.category, "data");
    assert.equal(data.resume.projects[0].title, "Dash");
    assert.equal(data.resume.experience[0].bullets[0], "Built dashboards in Power BI.");
    assert.ok(data.resume.summary.startsWith("Analyst."));
});

test("renders a one-page PDF and LaTeX with escaped characters", async () => {
    const { resume } = rb.buildFor(source, { title: "Python Developer", company: "Z", description: "Python, SQL" });
    const pdf = await rb.renderPdf(resume);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.equal((pdf.toString("latin1").match(/\/Type \/Page\b/g) || []).length, 1);
    const tex = rb.renderLatex(resume);
    assert.ok(tex.includes("Cert \\& Co") && tex.includes("\\end{document}") && tex.includes("2026 -- Present"));
    assert.equal(rb.fileNameFor(resume, { company: "Acme Corp!" }), "Asha_Verma.pdf");   // the name only: portals never see the company
});

test("the headline is the posting's role name only, never a level you do not hold", () => {
    const rb = require("../utils/jobs/resumeBuilder");
    const src = { name: "A", tagline: "Engineer", taglines: { backend: "Backend Developer" }, skills: [], projects: [], experience: [], summaries: {} };
    const head = (title) => rb.buildFor(src, { title, company: "X", description: "python api" }).resume.tagline;
    assert.equal(head("Software Engineer, Consumer Health"), "Software Engineer");
    assert.equal(head("Data Analyst | United Kingdom | Remote"), "Data Analyst");
    assert.equal(head("AI Engineer (m/w/d)"), "AI Engineer");
    assert.notEqual(head("Senior Backend Engineer"), "Senior Backend Engineer");
});

test("what is sent to a cloud model for tailoring holds no name, contact, place, employer or school", async () => {
    const rb = require("../utils/jobs/resumeBuilder");
    const src = {
        name: "Asha Verma", email: "asha.verma@example.com", phone: "+91 90000 00000", location: "Pune, India", links: { linkedin: "https://linkedin.com/in/asha-verma" },
        summaries: { default: "Asha Verma builds data tools in Python; reach asha.verma@example.com." }, skills: [{ label: "Languages", items: ["Python", "SQL"] }],
        projects: [{ title: "Sales dashboard", stack: "Power BI", bullets: ["Built for Zentrix Labs in Pune"] }],
        experience: [{ title: "Data Intern", org: "Zentrix Labs", bullets: ["Worked at Zentrix Labs on SQL reports"] }], education: { title: "B.Tech at Orion Institute" }
    };
    let sent = "";
    await rb.buildForAI(src, { title: "Data Analyst", company: "Acme", description: "SQL" }, { run: async (_t, o) => { sent = JSON.stringify(o); return { ok: false }; } });
    for (const secret of ["Asha", "Verma", "asha.verma@example.com", "90000", "Pune", "Zentrix", "Orion", "linkedin.com"]) assert.ok(!sent.includes(secret), `${secret} must not be sent`);
    assert.ok(sent.includes("Python") && sent.includes("Power BI"));
});
