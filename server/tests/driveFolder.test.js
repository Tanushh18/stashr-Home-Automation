const test = require("node:test");
const assert = require("node:assert");
const { parseEmbeddedFolder, listPublicFolder } = require("../utils/driveFolder");

const HTML = '<div class="flip-entries"><div class="flip-entry" id="entry-1AbcFolder_x" tabindex="0" role="link"><div class="flip-entry-info"><a href="https://drive.google.com/drive/folders/1AbcFolder_x" target="_blank"><div class="flip-entry-list-icon"><div aria-label="Folder" class="x"></div></div><div class="flip-entry-title">Aadhaar &amp; PAN</div></a></div><div class="flip-entry-last-modified"><div>Apr 28</div></div></div>' +
    '<div class="flip-entry" id="entry-1File-y" tabindex="0" role="link"><div class="flip-entry-info"><a href="https://drive.google.com/file/d/1File-y/view?usp=drive_web" target="_blank"><div class="flip-entry-title">Ravi ID.pdf</div></a></div><div class="flip-entry-last-modified"><div>9/13/22</div></div></div></div>';

test("parses folders and files from Drive's embedded folder view", () => {
    const rows = parseEmbeddedFolder(HTML);
    assert.deepStrictEqual(rows.map((r) => [r.id, r.name, r.isFolder, r.typeLabel, r.modifiedText]), [
        ["1AbcFolder_x", "Aadhaar & PAN", true, "Folder", "Apr 28"],
        ["1File-y", "Ravi ID.pdf", false, "PDF", "9/13/22"]
    ]);
    assert.match(rows[1].webViewLink, /file\/d\/1File-y/);
});

test("a missing or private folder is a clear error", async () => {
    await assert.rejects(listPublicFolder("x", "", async () => ({ status: 404, ok: false })), (e) => e.status === 404);
    await assert.rejects(listPublicFolder("x", "", async () => ({ status: 200, ok: true, text: async () => "<a href='https://accounts.google.com/ServiceLogin'>" })), (e) => e.status === 403);
});

test("passes the resource key of an older shared folder", async () => {
    let url = "";
    const rows = await listPublicFolder("F1", "0-key", async (u) => { url = u; return { status: 200, ok: true, text: async () => HTML }; });
    assert.match(url, /id=F1&resourcekey=0-key/);
    assert.strictEqual(rows.length, 2);
});
