/**
 * Jarvis talk mode: the answer arrives in pieces; each finished sentence is spoken while the rest is still being written.
 * makeSplitter(onSentence) -> { push(piece), flush() }. A sentence ends at . ! ? । followed by a space (not inside "4.2" or
 * "Rs. 5"); very long runs are cut at a comma so speech starts early. Pure.
 */
export function makeSplitter(onSentence, { maxLen = 180 } = {}) {
  let buf = "";
  const emit = (s) => { const t = s.replace(/\s+/g, " ").trim(); if (t) onSentence(t); };
  return {
    push(piece) {
      buf += String(piece || "");
      for (;;) {
        const m = /(?<!\b(?:Rs|Mr|Mrs|Dr|vs|No|St))([.!?।]+)(\s+)(?=\S)/.exec(buf);
        if (m && m.index + m[1].length <= buf.length) {
          const cut = m.index + m[1].length;
          if (!/\d$/.test(buf.slice(0, m.index)) || !/^\d/.test(buf.slice(cut + m[2].length))) { emit(buf.slice(0, cut)); buf = buf.slice(cut + m[2].length); continue; }
        }
        if (buf.length > maxLen) {
          const c = buf.lastIndexOf(", ", maxLen);
          if (c > 40) { emit(buf.slice(0, c + 1)); buf = buf.slice(c + 2); continue; }
        }
        break;
      }
    },
    flush() { emit(buf); buf = ""; }
  };
}
