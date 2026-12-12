/*
 * Shared text helpers for Stashr Jobs Autopilot: normalising company / title / location strings, the skills dictionary used by the
 * resume reader, the job-description reader and the matcher, and the country of a job location.
 *
 * Everything here is pure (no database, no network) so it is unit tested directly (tests/jobsAutopilot.test.js).
 */
const crypto = require("crypto");

const squash = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const lower = (v) => squash(v).toLowerCase();
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");

/** Company names without legal suffixes and punctuation: "Acme Technologies Pvt. Ltd." -> "acme technologies". */
function normCompany(v) {
    return lower(v)
        .replace(/&amp;/g, "&")
        .replace(/\b(private|pvt|limited|ltd|llc|inc|incorporated|corp|corporation|co|gmbh|plc|llp|sa|bv|ag|pte|l\.?l\.?c)\b\.?/g, " ")
        .replace(/[^a-z0-9& ]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/** Titles without requisition numbers, brackets and seniority noise that differs between boards for the same opening. */
function normTitle(v) {
    return lower(v)
        .replace(/\((?:[^)]*)\)|\[(?:[^\]]*)\]/g, " ")              // "(Remote)", "[2026]"
        .replace(/\b(req|requisition|job)\s*(id|#|no\.?)?\s*[:#-]?\s*[a-z0-9-]*\d[a-z0-9-]*/g, " ")
        .replace(/\s[-–|]\s.*$/, "")                                 // "Software Engineer - Payments | Bangalore" -> "software engineer"
        .replace(/\bsr\.?\b/g, "senior").replace(/\bjr\.?\b/g, "junior")
        .replace(/[^a-z0-9+#. ]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function normLocation(v) {
    return lower(v).replace(/\b(india|in)\b/g, " ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

/** The same opening seen on two boards (Greenhouse and LinkedIn, say) has the same fingerprint. */
function fingerprint({ company, title, location }) {
    return sha(`${normCompany(company)}|${normTitle(title)}|${normLocation(location).split(" ").slice(0, 2).join(" ")}`).slice(0, 32);
}

/** A URL without tracking parameters and fragments, so the same apply page is recognised twice. */
function canonicalUrl(raw) {
    try {
        const u = new URL(String(raw || "").trim());
        u.hash = "";
        for (const k of [...u.searchParams.keys()]) if (/^(utm_|gh_src|source|ref|src|trk|lever-source|lever-origin|ashby_jid|_ga|mc_)/i.test(k)) u.searchParams.delete(k);
        u.hostname = u.hostname.toLowerCase();
        let s = u.toString();
        if (s.endsWith("/")) s = s.slice(0, -1);
        return s;
    } catch { return ""; }
}

/**
 * The skills dictionary: canonical name -> aliases (lower-case). Matching is whole-token so "go" never matches "google" and "r"
 * is not listed at all (too ambiguous in free text). Grouped only for readability.
 */
const SKILLS = {
    // languages
    python: ["python", "python3"], javascript: ["javascript", "js", "ecmascript"], typescript: ["typescript", "ts"], java: ["java"],
    "c++": ["c++", "cpp"], c: [], "c#": ["c#", "csharp"], go: ["golang", "go lang"], rust: ["rust"], kotlin: ["kotlin"], swift: ["swift"],
    php: ["php"], ruby: ["ruby"], scala: ["scala"], sql: ["sql"], bash: ["bash", "shell scripting"], html: ["html", "html5"], css: ["css", "css3"],
    // backend / web
    "node.js": ["node.js", "nodejs", "node js", "node"], "express.js": ["express.js", "expressjs", "express"], "react.js": ["react.js", "reactjs", "react"],
    "next.js": ["next.js", "nextjs"], angular: ["angular"], vue: ["vue", "vue.js", "vuejs"], django: ["django"], flask: ["flask"], fastapi: ["fastapi"],
    "spring boot": ["spring boot", "springboot"], "rest api": ["rest api", "rest apis", "restful", "rest"], graphql: ["graphql"], microservices: ["microservices", "micro-services"],
    ".net": [".net", "dotnet", "asp.net"], grpc: ["grpc"],
    // data / databases
    mongodb: ["mongodb", "mongo"], mysql: ["mysql"], postgresql: ["postgresql", "postgres"], redis: ["redis"], elasticsearch: ["elasticsearch", "elastic search"],
    kafka: ["kafka"], rabbitmq: ["rabbitmq"], snowflake: ["snowflake"], databricks: ["databricks"], spark: ["spark", "pyspark", "apache spark"], hadoop: ["hadoop"],
    airflow: ["airflow"], dbt: ["dbt"], "sql server": ["sql server", "mssql"], oracle: ["oracle database", "pl/sql"], dynamodb: ["dynamodb"], bigquery: ["bigquery"],
    // ML / AI
    "machine learning": ["machine learning", "ml"], "deep learning": ["deep learning"], nlp: ["nlp", "natural language processing"],
    "computer vision": ["computer vision", "opencv"], "generative ai": ["generative ai", "genai", "gen ai"], llm: ["llm", "llms", "large language models", "large language model"],
    rag: ["rag", "retrieval augmented generation", "retrieval-augmented generation"], langchain: ["langchain"], "scikit-learn": ["scikit-learn", "sklearn", "scikit learn"],
    tensorflow: ["tensorflow"], pytorch: ["pytorch", "torch"], keras: ["keras"], pandas: ["pandas"], numpy: ["numpy"], matplotlib: ["matplotlib"],
    "hugging face": ["hugging face", "huggingface", "transformers"], mlops: ["mlops"], "vector database": ["vector database", "vector databases", "vector db", "pinecone", "faiss", "chroma"],
    statistics: ["statistics", "statistical analysis"], "data analysis": ["data analysis", "data analytics", "eda", "exploratory data analysis"],
    "data visualization": ["data visualization", "data visualisation"], "power bi": ["power bi", "powerbi"], tableau: ["tableau"], excel: ["excel", "ms excel"],
    "feature engineering": ["feature engineering"], regression: ["regression"], classification: ["classification"], clustering: ["clustering"], openai: ["openai api", "openai"],
    // cloud / devops
    aws: ["aws", "amazon web services"], azure: ["azure", "microsoft azure"], gcp: ["gcp", "google cloud"], docker: ["docker"], kubernetes: ["kubernetes", "k8s"],
    terraform: ["terraform"], jenkins: ["jenkins"], "ci/cd": ["ci/cd", "cicd", "continuous integration"], linux: ["linux", "unix"], git: ["git", "github", "gitlab"],
    // practice
    agile: ["agile", "scrum"], "data structures": ["data structures", "algorithms", "dsa"], jira: ["jira"], postman: ["postman"], jupyter: ["jupyter"]
};
const ALIAS_LIST = [];
for (const [canon, aliases] of Object.entries(SKILLS)) for (const a of new Set([canon, ...aliases])) if (a && a.length > 1) ALIAS_LIST.push([a, canon]);
ALIAS_LIST.sort((a, b) => b[0].length - a[0].length);   // longest first: "machine learning" before "ml"
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALIAS_RE = ALIAS_LIST.map(([a, canon]) => [new RegExp(`(^|[^a-z0-9+#.])${escRe(a)}(?=[^a-z0-9+#]|$)`, "i"), canon, a]);

/** Every dictionary skill named in the text, canonical names, each once. */
function skillsIn(text) {
    const s = ` ${lower(text)} `;
    const found = new Set();
    for (const [re, canon, alias] of ALIAS_RE) {
        if (found.has(canon)) continue;
        // "go" / "c" / "express" / "react" / "node" / "rest" are words of plain English too: they count only next to a tech cue.
        if (["express", "react", "node", "rest", "spark", "swift", "excel", "rust", "torch", "transformers", "ts", "js", "ml"].includes(alias)) {
            const m = re.exec(s);
            if (!m) continue;
            const around = s.slice(Math.max(0, m.index - 40), m.index + alias.length + 40);
            if (!/(api|js|framework|library|stack|developer|engineer|backend|frontend|python|node|java|sql|data|model|learning|skills?|experience|,|\/|\()/i.test(around)) continue;
            found.add(canon);
            continue;
        }
        if (re.test(s)) found.add(canon);
    }
    return [...found];
}

const COUNTRIES = [
    ["india", /\b(india|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|gurugram|gurgaon|noida|delhi|new delhi|kolkata|ahmedabad|jaipur|kochi|chandigarh|indore|coimbatore|thiruvananthapuram|trivandrum|mohali|bhopal|nagpur|vadodara|visakhapatnam|ncr)\b/],
    ["united states", /\b(united states|usa|u\.s\.a?\.?|us|new york|nyc|san francisco|seattle|austin|boston|chicago|los angeles|denver|atlanta|remote[- ]us|california|texas|washington|massachusetts|ny|ca|tx|wa|ma|co|il|ga)\b/],
    ["united kingdom", /\b(united kingdom|uk|london|manchester|edinburgh|england|scotland)\b/],
    ["canada", /\b(canada|toronto|vancouver|montreal|ottawa|ontario|quebec|british columbia|alberta|calgary|waterloo)\b/],
    ["germany", /\b(germany|berlin|munich|hamburg|frankfurt)\b/],
    ["singapore", /\bsingapore\b/],
    ["united arab emirates", /\b(uae|united arab emirates|dubai|abu dhabi)\b/],
    ["australia", /\b(australia|sydney|melbourne)\b/],
    ["netherlands", /\b(netherlands|amsterdam)\b/],
    ["ireland", /\b(ireland|dublin)\b/],
    ["france", /\b(france|paris)\b/],
    ["poland", /\b(poland|warsaw|krakow)\b/],
    ["japan", /\b(japan|tokyo)\b/]
];
/** The country a location names, or "" when it does not say (e.g. "Remote"). India wins when both appear ("Bangalore / Remote US"). */
function countryOf(location) {
    const s = lower(location);
    if (!s) return "";
    for (const [name, re] of COUNTRIES) if (re.test(s)) return name;
    return "";
}

/** Remote / hybrid / onsite from the posting's own words. */
function workplaceOf(...texts) {
    const s = lower(texts.filter(Boolean).join(" "));
    if (/\bhybrid\b/.test(s)) return "hybrid";
    if (/\b(fully remote|remote[- ]first|100% remote|work from home|wfh|remote)\b/.test(s)) return "remote";
    if (/\b(on-?site|in[- ]office|office[- ]based|work from office)\b/.test(s)) return "onsite";
    return "unknown";
}

/** HTML -> readable text: block tags become new lines, entities decoded, scripts/styles dropped. */
function htmlToText(html) {
    return String(html || "")
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<\s*br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|h[1-6]|tr|ul|ol|section)>/gi, "\n")
        .replace(/<li[^>]*>/gi, "\n• ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&#x27;|&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s*\n\s*\n+/g, "\n\n")
        .split("\n").map((l) => l.trim()).join("\n").trim();
}

module.exports = { squash, lower, sha, normCompany, normTitle, normLocation, fingerprint, canonicalUrl, SKILLS, skillsIn, countryOf, workplaceOf, htmlToText };
