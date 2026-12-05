/**
 * A small streaming ZIP writer (stored, no compression: the files are PDFs and photos that do not shrink anyway). Each entry is
 * written as its bytes arrive, with a data descriptor after it, so nothing is held in memory. Up to 4 GB in all (no ZIP64).
 */
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
})();
function crc32(buf, crc = 0) {
    let c = (crc ^ 0xffffffff) >>> 0;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d = new Date()) {
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2));
    const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { time, date };
}

const FLAGS = 0x0808;              // bit 3: sizes in a data descriptor; bit 11: UTF-8 names

class ZipWriter {
    /** `write(buffer)` must return a promise that resolves when the bytes are taken (back-pressure). */
    constructor(write) { this.write = write; this.offset = 0; this.entries = []; this.names = new Set(); }

    async out(buf) { this.offset += buf.length; await this.write(buf); }

    /** A name not used yet in this ZIP ("a.pdf", "a (2).pdf"…), without path tricks. */
    uniqueName(name) {
        let base = String(name || "file").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").trim().slice(0, 180) || "file";
        let n = base, i = 2;
        const dot = base.lastIndexOf(".");
        while (this.names.has(n.toLowerCase())) { n = dot > 0 ? `${base.slice(0, dot)} (${i})${base.slice(dot)}` : `${base} (${i})`; i++; }
        this.names.add(n.toLowerCase());
        return n;
    }

    /** Adds one file from an async iterable of chunks. Returns its size. */
    async add(name, chunks) {
        const nameBuf = Buffer.from(this.uniqueName(name), "utf8");
        const { time, date } = dosTime();
        const start = this.offset;
        const h = Buffer.alloc(30);
        h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(FLAGS, 6); h.writeUInt16LE(0, 8);
        h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(0, 14); h.writeUInt32LE(0, 18); h.writeUInt32LE(0, 22);
        h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
        await this.out(Buffer.concat([h, nameBuf]));
        let crc = 0, size = 0;
        for await (const chunk of chunks) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); crc = crc32(b, crc); size += b.length; await this.out(b); }
        const dd = Buffer.alloc(16);
        dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12);
        await this.out(dd);
        this.entries.push({ nameBuf, crc, size, start, time, date });
        return size;
    }

    /** The central directory and the end record. */
    async finish() {
        const cdStart = this.offset;
        for (const e of this.entries) {
            const c = Buffer.alloc(46);
            c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(FLAGS, 8); c.writeUInt16LE(0, 10);
            c.writeUInt16LE(e.time, 12); c.writeUInt16LE(e.date, 14); c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24);
            c.writeUInt16LE(e.nameBuf.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36);
            c.writeUInt32LE(0, 38); c.writeUInt32LE(e.start, 42);
            await this.out(Buffer.concat([c, e.nameBuf]));
        }
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(this.entries.length, 8);
        end.writeUInt16LE(this.entries.length, 10); end.writeUInt32LE(this.offset - cdStart, 12); end.writeUInt32LE(cdStart, 16); end.writeUInt16LE(0, 20);
        await this.out(end);
    }
}

module.exports = { ZipWriter, crc32 };
