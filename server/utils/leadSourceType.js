"use strict";

/** Map a lead's source-list label to the human-readable service represented by its sheet. */
function leadSourceType(origin) {
    const value = String(origin || "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (value.includes("construction")) return "Construction form";
    if (value.includes("sale") && (value.includes("lead") || value === "sale")) return "Sale of flat";
    return "";
}

module.exports = { leadSourceType };
