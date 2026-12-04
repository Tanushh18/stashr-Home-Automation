/*
 * API credentials. Format  sk-stashr_<43 url-safe chars>  = 256 bits from crypto.randomBytes.
 * Only HMAC-SHA256(key, pepper) is stored. The key is high-entropy random, so a fast keyed hash is the right tool (a slow
 * password hash adds nothing and would make every request expensive). Comparison is constant-time.
 */
const crypto = require("node:crypto");

const PREFIX = "sk-stashr_";
const FORMAT = /^sk-stashr_[A-Za-z0-9_-]{43}$/;

const pepper = () => process.env.AI_KEY_PEPPER || process.env.SECRET_KEY || "stashr-ai-dev-pepper";
const hashKey = (key) => crypto.createHmac("sha256", pepper()).update(String(key)).digest("hex");
const newKeyId = () => "key_" + crypto.randomBytes(8).toString("hex");

function generateKey() {
  const key = PREFIX + crypto.randomBytes(32).toString("base64url");
  return { key, hash: hashKey(key), prefix: key.slice(0, PREFIX.length + 6) + "…", keyId: newKeyId() };
}

/** Constant-time equality of two hex digests (different lengths are simply unequal). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Verify a presented key against a stored digest. */
const verifyKey = (key, storedHash) => FORMAT.test(String(key)) && safeEqual(hashKey(key), storedHash);

/** Short digest used to recognise repeated bad attempts without keeping the attempted secret. */
const attemptDigest = (token) => crypto.createHash("sha256").update(String(token)).digest("hex").slice(0, 10);

const readBearer = (req) => {
  const h = String(req.headers.authorization || "");
  return /^bearer\s+/i.test(h) ? h.replace(/^bearer\s+/i, "").trim() : "";
};

module.exports = { PREFIX, FORMAT, generateKey, hashKey, verifyKey, safeEqual, attemptDigest, readBearer, newKeyId };
