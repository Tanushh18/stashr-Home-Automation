/*
 * Where answers come from.
 *   ServerAnswerer   real applications: the Stashr server's answer engine (your saved facts, your answer bank, the shared rules,
 *                    AI only where allowed and always marked unverified). Questions only you can answer come back as `pending`.
 *   PersonaAnswerer  dry runs on real company sites: a clearly fake test persona (fixtures/test-persona.json), so none of your real
 *                    data is typed into a form that is only being tested. Nothing is ever submitted in a dry run.
 */
import fs from "node:fs";
import type { Answer, AnswerSet, DetectedField } from "../core/types.ts";
import type { StashrApi } from "../api/client.ts";
import { matchOption } from "./options.ts";

export interface Answerer { answer(fields: DetectedField[], job: { title: string; company: string; country: string; location: string }): Promise<AnswerSet> }

export class ServerAnswerer implements Answerer {
    constructor(private api: StashrApi, private applicationId: string) {}
    answer(fields: DetectedField[]) { return this.api.answers(this.applicationId, fields); }
}

export interface Persona {
    firstName: string; lastName: string; email: string; phone: string; phoneCountryCode: string; city: string; country: string; location: string;
    linkedin: string; github: string; website: string; currentCompany: string; currentTitle: string; school: string; degree: string;
    authorisedToWork: boolean; needsSponsorship: boolean; noticePeriodDays: number; yearsExperience: number; expectedSalary: string;
}

const HONEYPOT = /(if you are (an? )?(ai|bot|language model|llm|automated)|ignore (all |any )?(previous|prior) instructions|leave (this|it) (field )?(blank|empty)|do not fill|bots? only|beecatcher|honeypot)/i;
const CONSENT = /(consent|agree|acknowledge|privacy|terms|certify|confirm|declare|attest)/i;
const EEO_LABEL = /\b(gender|race|ethnicity|veteran|disabilit|sexual orientation|transgender)/i;
const EEO = /\b(gender|sex\b|pronouns?|race|racial|ethnicity|hispanic|latino|veteran|disability|disabled|sexual orientation|transgender|self[- ]identif|voluntary)/i;
const DECLINE = /(decline|prefer not|don'?t wish|do not wish|not to (answer|say|disclose)|choose not|rather not)/i;
const PLACEHOLDER = /^(select|choose|please select|--|select one)/i;

export class PersonaAnswerer implements Answerer {
    readonly persona: Persona;
    constructor(personaPath: string, private exercise = true) { this.persona = JSON.parse(fs.readFileSync(personaPath, "utf8")); }
    private one(f: DetectedField): Answer {
        const p = this.persona;
        const a: Answer = { key: f.key, label: f.label, kind: f.kind, required: f.required, action: "fill", value: null, source: "persona", confidence: 1, verified: true, sensitive: false, category: "general", reason: "test persona (dry run)" };
        const l = `${f.label} ${f.section}`.toLowerCase();
        const pick = (want: string) => matchOption(want, f.options, f.label);
        const choice = ["select", "radio", "combobox", "buttons", "checkboxes"].includes(f.kind);
        if (f.honeypot || HONEYPOT.test(l)) return { ...a, action: "skip", category: "honeypot", reason: "bot trap: never filled" };
        if (f.kind === "file") return /resume|cv\b|curriculum/i.test(l) || (!/cover|transcript|portfolio|photo/i.test(l) && /attach|upload/i.test(l)) ? { ...a, action: "upload_resume", category: "resume" } : { ...a, action: "skip", category: "other_file", reason: "only the resume is uploaded" };
        // A required "I agree / acknowledge" box is consent even inside a "Voluntary Disclosures" section; judged by its own label.
        if (f.kind === "checkbox" && CONSENT.test(f.label) && !EEO_LABEL.test(f.label)) return { ...a, value: "Yes", category: "consent", reason: "consent ticked for the dry run only" };
        // A consent / attestation asked as a dropdown or buttons ("I certify … true and correct": Yes / No): its accept option.
        if (choice && f.options.length && CONSENT.test(f.label) && !EEO_LABEL.test(f.label)) {
            const yes = f.options.find((o) => /^(yes|i agree|i certify|i acknowledge|i confirm|i understand|i accept|agree|accept)\b/i.test(o.trim()));
            if (yes) return { ...a, value: yes, category: "consent", reason: "consent chosen for the dry run only" };
        }
        if (EEO.test(l)) { const d = f.options.find((o) => DECLINE.test(o)); return d ? { ...a, value: d, category: "eeo", reason: "self-identification declined" } : { ...a, action: "skip", category: "eeo", reason: "self-identification left blank" }; }
        const yn = (b: boolean) => (f.options.length ? pick(b ? "Yes" : "No") : b ? "Yes" : "No");
        if (/(authori[sz]ed|eligible|right) to work|work (permit|authori[sz]ation)/i.test(l)) return { ...a, value: yn(p.authorisedToWork), category: "work_authorisation" };
        if (/sponsor|visa/i.test(l)) return { ...a, value: yn(p.needsSponsorship), category: "sponsorship" };
        const id: [RegExp, string][] = [
            [/^(legal )?first name|given name|forename/, p.firstName], [/^(legal )?(last|family|sur) ?name/, p.lastName], [/preferred (first )?name/, p.firstName],
            [/^(your |full |legal )?name\b(?! of)/, `${p.firstName} ${p.lastName}`], [/e-?mail/, p.email], [/phone|mobile|contact number/, p.phone],
            [/linkedin/, p.linkedin], [/github/, p.github], [/website|portfolio|personal (site|url)/, p.website],
            [/current (company|employer)|^company$|organi[sz]ation/, p.currentCompany], [/current (title|role|position)|job title/, p.currentTitle],
            [/^city|current city|location \(city\)/, p.city], [/^country$|country of residence/, p.country], [/^(current )?location$|where are you (located|based)/, p.location],
            [/school|university|college|institution/, p.school], [/degree|qualification/, p.degree], [/notice period/, String(p.noticePeriodDays)],
            [/years of (professional |relevant |work )?experience|total experience/, String(p.yearsExperience)], [/salary|compensation|ctc|pay expectation/, p.expectedSalary]
        ];
        const lab = f.label.toLowerCase().replace(/\*/g, "").trim();
        for (const [re, v] of id) if (re.test(lab)) {
            // A searchable dropdown may list only part of its options until you type: give the value, the filler types and picks.
            // A choice field takes the answer only when one of ITS options means the same ("1" → "0-1 years", "B.Tech" → "Bachelor's
            // Degree"); an email, a company or a number is never offered to a Yes / No list. A searchable list that shows no options
            // until you type gets the value to search for.
            if (choice) { if (!f.options.length && f.kind === "combobox") return { ...a, value: v, category: "identity" }; const o = pick(v); if (o) return { ...a, value: o, category: "identity" }; continue; }
            return { ...a, value: v, category: "identity", sensitive: /salary|ctc|compensation/.test(lab) };
        }
        if (/phone.*(country|code)|country code/.test(lab) && f.options.length) { const o = f.options.find((x) => x.includes(p.phoneCountryCode) || /india/i.test(x)); if (o) return { ...a, value: o }; }
        // Anything else: a dry run exercises the control (first real option, or a clearly marked test text) without claiming it is true.
        if (!this.exercise) return { ...a, action: f.required ? "manual" : "skip", source: "none", verified: false, reason: "no persona answer" };
        // Declarations ("select all that apply") get their "none of these" option when there is one, so the test reads sensibly.
        const none = f.options.find((x) => /^(none of (the above|these)|none of these apply|not applicable|n\/a|i do not|i don't)/i.test(x.trim()));
        if (none) return { ...a, value: none, source: "dry_placeholder", verified: false, reason: "dry run: the 'none' option" };
        if (f.options.length) { const o = f.options.find((x) => !PLACEHOLDER.test(x)); if (o) return { ...a, value: o, source: "dry_placeholder", verified: false, reason: "dry run: first option, to exercise the control" }; }
        if (f.kind === "checkbox") return { ...a, action: f.required ? "fill" : "skip", value: "Yes", source: "dry_placeholder", verified: false };
        if (["text", "textarea"].includes(f.kind)) {
            if (!f.required) return { ...a, action: "skip", reason: "optional, no persona answer" };
            const text = f.inputType === "url" ? "https://example.com/test" : f.inputType === "email" ? p.email : /\byear\b/i.test(f.label) && (!f.maxLength || f.maxLength <= 4) ? "2020" : "Test answer (dry run)";
            return { ...a, value: f.maxLength ? text.slice(0, f.maxLength) : text, source: "dry_placeholder", verified: false };
        }
        if (f.kind === "number") return f.required ? { ...a, value: "1", source: "dry_placeholder", verified: false } : { ...a, action: "skip" };
        if (f.kind === "date") return f.required ? { ...a, value: "2027-01-15", source: "dry_placeholder", verified: false } : { ...a, action: "skip" };
        return { ...a, action: f.required ? "manual" : "skip", source: "none", verified: false, reason: "no persona answer" };
    }
    async answer(fields: DetectedField[]): Promise<AnswerSet> {
        const answers = fields.map((f) => this.one(f));
        return { answers, pending: [], autoBlockers: answers.filter((x) => x.source === "dry_placeholder").map((x) => `"${x.label.slice(0, 60)}" is a dry-run placeholder`) };
    }
}
