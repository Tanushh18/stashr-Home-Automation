/** What a file really is, by its first bytes (never by its name or the type the sender claims). */
function sniff(buf) {
    if (!buf || buf.length < 12) return null;
    const ascii = (a, b) => buf.toString("latin1", a, b);
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { kind: "image", ext: "jpg" };
    if (buf[0] === 0x89 && ascii(1, 4) === "PNG") return { kind: "image", ext: "png" };
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { kind: "image", ext: "webp" };
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { kind: "audio", ext: "wav" };
    if (ascii(0, 4) === "fLaC") return { kind: "audio", ext: "flac" };
    if (ascii(0, 4) === "OggS") return { kind: "audio", ext: "ogg" };
    if (ascii(4, 8) === "ftyp" && /M4A|M4B|mp42|isom|mp41|dash/.test(ascii(8, 12))) return { kind: "audio", ext: "m4a" };
    if (ascii(0, 3) === "ID3") return { kind: "audio", ext: "mp3" };
    if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return { kind: "audio", ext: "aac" };
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return { kind: "audio", ext: "mp3" };
    return null;
}

/** A YouTube video link -> its canonical form, or null. */
function youtubeUrl(text) {
    const m = String(text || "").match(/https?:\/\/[^\s<>"]+/i);
    if (!m) return null;
    let u;
    try { u = new URL(m[0]); } catch { return null; }
    const host = u.hostname.replace(/^(www|m|music)\./, "");
    let video = "";
    if (host === "youtu.be") video = u.pathname.slice(1);
    else if (host === "youtube.com") video = u.pathname === "/watch" ? u.searchParams.get("v") || "" : (/^\/(shorts|live|embed)\/([^/]+)/.exec(u.pathname) || [])[2] || "";
    return /^[A-Za-z0-9_-]{11}$/.test(video) ? `https://www.youtube.com/watch?v=${video}` : null;
}

/** "90", "1:30", "01:02:03" -> seconds; null when it is not a time. */
function seconds(text) {
    const s = String(text || "").trim();
    if (!/^(\d+(\.\d+)?|\d{1,2}(:[0-5]?\d){1,2}(\.\d+)?)$/.test(s)) return null;
    return s.split(":").reduce((t, x) => t * 60 + Number(x), 0);
}

module.exports = { sniff, youtubeUrl, seconds };
