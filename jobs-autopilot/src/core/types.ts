/** Shared shapes between the worker modules and the Stashr server (server/router/jobsAutopilot.js). */

export type FieldKind =
    | "text" | "textarea" | "number" | "date" | "select" | "radio" | "checkbox" | "checkboxes"
    | "combobox" | "buttons" | "file";

/** One form control as found on the page (form-detection/inpage.ts). */
export interface DetectedField {
    key: string;               // stable on this page: the data-sja-key attribute set on the control (or the radio/checkbox group)
    kind: FieldKind;
    inputType: string;         // email | tel | url | number | date | text ...
    label: string;
    required: boolean;
    options: string[];         // select / radio / checkboxes / buttons / combobox (after opening it)
    placeholder: string;
    maxLength: number;
    section: string;
    honeypot: boolean;         // a bot trap: hidden by CSS, or named like one ("beecatcher"); never filled
    value: string;             // what the control holds now
    disabled: boolean;
    readOnly: boolean;
    accept: string;            // file inputs
    multiple: boolean;
    widget: string;            // react-select | workday-listbox | workday-multiselect | native | aria-combobox | yes-no ...
}

export type Action = "fill" | "skip" | "upload_resume" | "manual";

/** What to put in one field (server utils/jobs/fieldAnswers.js, or the dry-run persona). */
export interface Answer {
    key: string;
    label: string;
    kind: string;
    required: boolean;
    action: Action;
    value: string | null;
    source: string;            // profile | policy | bank | seed | llm | resume | persona | dry_placeholder | none
    confidence: number;
    verified: boolean;
    sensitive: boolean;
    category: string;
    reason: string;
}

export interface PendingQuestion { questionId?: string; text?: string; label?: string; kind: string; options: string[]; reason: string }

export interface AnswerSet { answers: Answer[]; pending: PendingQuestion[]; autoBlockers: string[] }

/** The outcome of filling one field, after reading the value back from the page. */
export interface FillResult {
    key: string;
    label: string;
    kind: string;
    required: boolean;
    action: Action;
    value: string;             // what we meant to put
    shownAs: string;           // what the page shows after filling (formatted, truncated…)
    ok: boolean;
    verified: boolean;         // the answer was grounded (not AI / not a placeholder)
    source: string;
    category: string;
    sensitive: boolean;
    confidence: number;
    note: string;
}

export type BlockerKind =
    | "captcha" | "captcha_invisible" | "access_denied" | "login_required" | "mfa" | "email_code" | "already_applied" | "application_cap"
    | "closed" | "not_found" | "unsupported" | "error_page" | "application_policy";

export interface Blocker { kind: BlockerKind; text: string; fatal: boolean }

export interface Evidence { kind: "url" | "text" | "unmounted" | "none"; url: string; text: string; applicationId: string; screenshot: string }

export interface StepReport {
    index: number;
    name: string;
    fields: DetectedField[];
    results: FillResult[];
    missingRequired: string[];
    validationErrors: string[];
    blockers: Blocker[];
    screenshot: string;
}

export type RunMode = "dry" | "assisted" | "auto";

export interface RunReport {
    url: string;
    adapter: string;
    mode: RunMode;
    startedAt: string;
    finishedAt: string;
    steps: StepReport[];
    resumeUploaded: boolean;
    resumeShownAs: string;
    blockers: Blocker[];
    reachedReview: boolean;
    submitted: boolean;
    outcome: string;           // dry_run_complete | blocked:<kind> | needs_input | awaiting_approval | submitted | submission_unconfirmed | failed:<category>
    evidence: Evidence | null;
    notes: string[];
}
