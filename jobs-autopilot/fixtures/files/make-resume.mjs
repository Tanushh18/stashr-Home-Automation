// Builds fixtures/files/Test_Candidate_Resume.pdf: a small, valid, text-based PDF for a FAKE person (dry runs and tests only).
import fs from "node:fs";
const lines = ["Testa Candidate", "Bengaluru, India | testa.candidate@example.com", "TEST RESUME - NOT A REAL PERSON", "EXPERIENCE",
    "Software Engineer (test) | Example Test Company | Jan 2025 - Present", "- Built REST APIs in Node.js with MongoDB", "EDUCATION",
    "B.Tech, Example Institute of Technology | 2020 - 2024", "SKILLS", "Python, JavaScript, Node.js, MongoDB, SQL"];
const esc = (s) => s.replace(/[\\()]/g, (c) => "\\" + c);
const content = "BT /F1 11 Tf 14 TL 56 780 Td " + lines.map((l) => `(${esc(l)}) Tj T*`).join(" ") + " ET";
const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
let pdf = "%PDF-1.4\n"; const offs = [];
objs.forEach((o, i) => { offs.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
fs.writeFileSync(new URL("./Test_Candidate_Resume.pdf", import.meta.url), pdf);
console.log("wrote Test_Candidate_Resume.pdf", Buffer.byteLength(pdf), "bytes");
