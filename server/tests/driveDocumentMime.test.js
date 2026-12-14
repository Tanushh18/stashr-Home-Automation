const { test } = require("node:test");
const assert = require("node:assert/strict");
const { idFileMime } = require("../utils/driveDocumentMime");

test("Drive filename extension is detected when its MIME label is blank", () => {
    assert.equal(idFileMime({ name: "10th marksheet Tanush.pdf", mimeType: "" }), "application/pdf");
});

test("known MIME values and generic MIME values are handled safely", () => {
    assert.equal(idFileMime({ name: "statement.PDF", mimeType: "application/octet-stream" }), "application/pdf");
    assert.equal(idFileMime({ name: "photo.jpg", mimeType: "image/jpeg" }), "image/jpeg");
    assert.equal(idFileMime({ name: "archive.zip", mimeType: "ZIP" }), "application/zip");
});

test("folders, Google Workspace documents and extensionless files are rejected", () => {
    assert.throws(() => idFileMime({ name: "Folder", isFolder: true }), /Folders cannot be sent/);
    assert.throws(() => idFileMime({ name: "Sheet", mimeType: "application/vnd.google-apps.spreadsheet" }), /Google Workspace document/);
    assert.throws(() => idFileMime({ name: "No extension", mimeType: "" }), /no supported file extension/);
});
