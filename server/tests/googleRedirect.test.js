const test = require("node:test");
const assert = require("node:assert/strict");
const { googleRedirectUri } = require("../utils/googleRedirect");

const ORACLE = "https://api.130-210-11-74.sslip.io", OLD = "https://password-manager-server-g305.onrender.com/photo-cloud/google/callback";

test("on the Oracle VM the server's own address wins over an old saved one", () => {
    assert.equal(googleRedirectUri({ SELF_URL: ORACLE + "/", GOOGLE_PHOTO_REDIRECT_URI: OLD }), ORACLE + "/photo-cloud/google/callback");
});
test("on Render the saved address is kept", () => {
    assert.equal(googleRedirectUri({ RENDER: "true", SELF_URL: "https://x.onrender.com", GOOGLE_PHOTO_REDIRECT_URI: OLD }), OLD);
});
test("with no SELF_URL the saved address is used, and with neither it is localhost", () => {
    assert.equal(googleRedirectUri({ GOOGLE_PHOTO_REDIRECT_URI: OLD }), OLD);
    assert.equal(googleRedirectUri({}), "http://localhost:8000/photo-cloud/google/callback");
});

const req = (host, fwd) => ({ get: (h) => ({ host, "x-forwarded-host": fwd })[h.toLowerCase()] });
test("a request that reached a non-Render host uses that host, even with an old saved address", () => {
    assert.equal(googleRedirectUri({ RENDER: "true", GOOGLE_PHOTO_REDIRECT_URI: OLD }, req("127.0.0.1:8000", "api.130-210-11-74.sslip.io")), ORACLE + "/photo-cloud/google/callback");
});
test("a request to a Render host, or a local one, keeps the saved address", () => {
    assert.equal(googleRedirectUri({ GOOGLE_PHOTO_REDIRECT_URI: OLD }, req("password-manager-server-g305.onrender.com")), OLD);
    assert.equal(googleRedirectUri({ GOOGLE_PHOTO_REDIRECT_URI: OLD }, req("localhost:8000")), OLD);
});
