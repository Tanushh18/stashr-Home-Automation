"use strict";

const ID_MIME_BY_EXT = {
    pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    txt: "text/plain", rtf: "application/rtf", zip: "application/zip", csv: "text/csv"
};

function idFileMime(file) {
    if (!file || file.isFolder || file.mimeType === "application/vnd.google-apps.folder") {
        const error = new Error("Folders cannot be sent as WhatsApp documents.");
        error.status = 400;
        throw error;
    }
    const raw = String(file.mimeType || "").trim();
    if (raw.startsWith("application/vnd.google-apps.") || /google docs|google sheets|google slides|google drawings/i.test(raw)) {
        const error = new Error((file.name || "This item") + " is a Google Workspace document. Download or export it as PDF first, then select the PDF.");
        error.status = 415;
        throw error;
    }

    // The embedded public-Drive listing can expose only a type label (for example "PDF"), not a MIME string.
    // Prefer a real Drive MIME when available; otherwise infer it from the filename's final extension.
    const extension = String(file.name || "").trim().match(/\\.([a-z0-9]{1,10})$/i)?.[1]?.toLowerCase() || "";
    if (raw.includes("/") && raw !== "application/octet-stream") return raw;
    if (extension && ID_MIME_BY_EXT[extension]) return ID_MIME_BY_EXT[extension];
    if (raw.includes("/")) return raw;

    const error = new Error((file.name || "This item") + " has no supported file extension and cannot be sent as a document.");
    error.status = 415;
    throw error;
}

module.exports = { idFileMime, ID_MIME_BY_EXT };
