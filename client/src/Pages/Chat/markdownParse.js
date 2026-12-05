/* Plain-JS Markdown parsing for Stashr Chat (no React here, so tests can run it in Node). */

const INLINE = /(`[^`\n]+`)|(\*\*(?:[^*\n]|\*(?!\*))+?\*\*|__[^_\n]+?__)|(\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^\s)]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])|(\*[^*\s\n][^*\n]*?\*|_[^_\s\n][^_\n]*?_)|(~~[^~\n]+~~)/g;

export function tokenize(text) {
  const out = [];
  const re = new RegExp(INLINE.source, "g");   // its own regex: the nested calls must not move this one's lastIndex
  const s = String(text);
  let last = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ type: "text", text: s.slice(last, m.index) });
    const t = m[0];
    if (m[1]) out.push({ type: "code", text: t.slice(1, -1) });
    else if (m[2]) out.push({ type: "strong", children: tokenize(t.slice(2, -2)) });
    else if (m[3]) out.push({ type: "link", href: t.slice(t.indexOf("](") + 2, -1), children: tokenize(t.slice(1, t.indexOf("](")) ) });
    else if (m[4]) out.push({ type: "link", href: t, children: [{ type: "text", text: t }] });
    else if (m[5]) out.push({ type: "em", children: tokenize(t.slice(1, -1)) });
    else if (m[6]) out.push({ type: "del", children: tokenize(t.slice(2, -2)) });
    last = m.index + t.length;
  }
  if (last < s.length) out.push({ type: "text", text: s.slice(last) });
  return out;
}

const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

export function parseBlocks(src) {
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+#.-]*)/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      blocks.push({ type: "code", lang: fence[2], code: body.join("\n") });
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { blocks.push({ type: "h", level: h[1].length, text: h[2].replace(/\s*#+\s*$/, "") }); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: "hr" }); i++; continue; }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = cells(line), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      blocks.push({ type: "table", head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push({ type: "quote", text: body.join("\n") });
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (m && /\d/.test(m[2]) === ordered && m[1].length < 2) { items.push({ text: m[3], sub: [] }); i++; continue; }
        if (m && items.length) { items[items.length - 1].sub.push(m[3]); i++; continue; }      // nested item: one level
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) { items[items.length - 1].text += " " + lines[i].trim(); i++; continue; }
        break;
      }
      blocks.push({ type: ordered ? "ol" : "ul", items, start: ordered ? parseInt(li[2], 10) || 1 : 1 });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>|([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    blocks.push({ type: "p", text: para.join("\n") });
  }
  return blocks;
}

/* Text for the voice: code blocks, links and Markdown marks taken out. Used while streaming, so an unclosed code block cuts the text there. */
export function speakable(text) {
  let s = String(text || "");
  const open = (s.match(/```/g) || []).length % 2 === 1;
  if (open) s = s.slice(0, s.lastIndexOf("```"));
  return s
    .replace(/```[\s\S]*?```/g, " (code on the screen) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, "")
    .replace(/\|/g, ", ")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/^\s*>\s?/gm, "");
}
