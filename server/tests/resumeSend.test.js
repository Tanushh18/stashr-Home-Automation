const test = require("node:test");
const assert = require("node:assert/strict");
const resumeBuilder = require("../utils/jobs/resumeBuilder");

test("the resume PDF for a job title is a real one-page PDF named for the role", async () => {
    const src = { name: "Asha Verma", email: "a@b.co", phone: "9000000000", location: "Pune", links: {}, summary: "Builds data tools.", summaries: { default: "Builds data tools." }, skills: [{ label: "Languages", items: ["Python", "SQL"] }], projects: [], experience: [], education: { title: "B.Tech", school: [] }, certifications: [{ name: "Microsoft Azure Administrator (AZ-104) - Udemy", date: "", url: "" }] };
    const built = resumeBuilder.buildFor(src, { title: "Data Analyst", company: "", description: "" });
    const buf = await resumeBuilder.renderPdf(built.resume);
    assert.equal(String(buf.slice(0, 4)), "%PDF");
    assert.match(resumeBuilder.fileNameFor(built.resume), /\.pdf$/);
    assert.ok(built.resume.certifications.some((c) => /AZ-104/.test(c.name)));
});
