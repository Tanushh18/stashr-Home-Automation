/*
 * The company finder: every company name your LinkedIn and Naukri searches have shown is looked up on the public job boards (Greenhouse,
 * Lever, Ashby). A board that has an opening for one of your roles in India becomes a job source, so its new jobs are read from
 * then on like the others. A few names a minute, each name once. No pages are scraped and nothing is signed in to.
 */
const LiJob = require("../../models/liJob");
const JobSource = require("../../models/jobSource");
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");
const { fetchSource } = require("./sources");
const { countryOf } = require("./text");

const PER_RUN = 40;                       // names looked up per minute (was 10): the boards are the jobs whose forms fill best, so they are searched for hard
const KEEP = 5000;
// Tech companies hiring in India or remotely, tried by name besides the ones your searches show.
const SEED = "postman browserstack chargebee innovaccer uniphore whatfix gupshup exotel haptik yellowai moengage clevertap leadsquared darwinbox icertis highradius zenoti phonepe groww zepto meesho sharechat dream11 games24x7 mpl rapido porter delhivery shiprocket cars24 spinny acko digit policybazaar pinelabs cashfree setu smallcase zerodha angelone coindcx coinswitch upstox slice navi jupiter fi niyo khatabook dukaan apna unstop scaler upgrad physicswallah vedantu cuemath eruditus simplilearn greatlearning licious country-delight purplle mamaearth lenskart pharmeasy tata1mg practo curefit cultfit healthifyme nobroker housing magicbricks ixigo cleartrip makemytrip oyo urbancompany nutanix arista rippling deel remote oyster gusto brex ramp mercury plaid chime sofi affirm block toast shopify squarespace webflow vercel netlify render railway fly grafanalabs chronosphere honeycomb sentry datadog dynatrace pagerduty launchdarkly statsig amplitude mixpanel heap segment hightouch census fivetran airbyte dbtlabs astronomer prefect dagster temporal confluent redpanda materialize singlestore cockroachlabs yugabyte timescale neon planetscale supabase mongodb redis elastic clickhouse starburst dremio imply pinecone weaviate qdrant chroma langchain llamaindex huggingface cohere mistral anthropic openai scaleai labelbox snorkelai wandb runwayml stability elevenlabs deepgram assemblyai together fireworks anyscale modal replicate baseten cerebras groq sambanova lightmatter tenstorrent sourcegraph replit codeium cursor gitlab github circleci harness buildkite kong apollographql hasura stytch clerk auth0 okta sailpoint saviynt cyberark rapid7 tenable qualys crowdstrike sentinelone wiz orcasecurity snyk lacework netskope zscaler cloudflare fastly akamai twilio sendbird agora zoom slack discord reddit pinterest snap roblox unity epicgames riotgames nianticlabs duolingo coursera udemy chegg quora medium substack notion airtable coda asana monday clickup miro figma canva loom calendly docusign dropbox box egnyte freshworks zendesk intercom front helpscout gong outreach salesloft apollo zoominfo clari highspot seismic hubspot braze iterable klaviyo attentive sprinklr sprinthr thoughtspot sisense atlan alation collibra informatica talend matillion rivery hevodata sigmacomputing hex deepnote mode retool appsmith tooljet".split(" ");
const SUFFIX = /\b(pvt|private|ltd|limited|llp|llc|inc|incorporated|corp|corporation|technologies|technology|software|solutions|services|labs|india|group|global|hq)\b/g;

/** "Acme Technologies Pvt. Ltd." -> "acme" (the usual board name). "" when nothing usable is left. */
function slugOf(company) {
    const s = String(company || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(SUFFIX, " ").replace(/\s+/g, "");
    return s.length >= 3 && s.length <= 40 ? s : "";
}

async function run(owner, { settings, fetchImpl, perRun = PER_RUN } = {}) {
    const done = new Set((await JobAutopilotSettings.findOne({ owner }).select("probed").lean() || {}).probed || []);
    const have = new Set((await JobSource.find({ owner }).select("board company").lean()).flatMap((s) => [String(s.board).toLowerCase(), slugOf(s.company)]));
    // Company names from the remote-job feeds (Arbeitnow, Remotive, Jobicy, RemoteOK) too: many of them hire through a Greenhouse, Lever or Ashby board.
    const JobPosting = require("../../models/jobPosting");
    const fromFeeds = await JobPosting.distinct("company", { owner, source: { $in: ["arbeitnow", "remotive", "jobicy", "remoteok"] } }).catch(() => []);
    const names = [...await LiJob.distinct("company", { owner }), ...fromFeeds, ...SEED];
    const next = [];
    for (const name of names) {
        const slug = slugOf(name);
        if (!slug || done.has(slug) || have.has(slug) || next.some((n) => n.slug === slug)) continue;
        next.push({ slug, name });
        if (next.length >= perRun) break;
    }
    if (!next.length) return { probed: 0, added: 0 };
    const { prefilter } = require("./discovery");
    let added = 0;
    for (const { slug, name } of next) {
        for (const type of ["greenhouse", "lever", "ashby"]) {
            let list = [];
            try { list = await fetchSource({ type, board: slug, company: name }, { fetchImpl }); } catch { continue; }
            // An opening for one of your roles in one of your countries (India, USA, UK, UAE, Canada, Germany): another company that happens to share the name is unlikely to have one.
            if (!list.some((p) => !prefilter(p, settings.preferences || {}, 60))) continue;
            await JobSource.updateOne({ owner, type, board: slug, url: "" }, { $setOnInsert: { owner, type, board: slug, url: "", company: name } }, { upsert: true }).catch(() => {});
            added++;
            break;
        }
    }
    await JobAutopilotSettings.updateOne({ owner }, { $push: { probed: { $each: next.map((n) => n.slug), $slice: -KEEP } } });
    return { probed: next.length, added };
}

module.exports = { run, slugOf };
