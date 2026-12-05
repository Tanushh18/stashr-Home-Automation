import React, { useState } from "react";
import { parseBlocks, tokenize } from "./markdownParse";
export { speakable } from "./markdownParse";

/*
 * A small Markdown renderer for chat answers: headings, lists, quotes, tables, rules, fenced code with a Copy button,
 * inline code, bold, italic and links. It builds React elements (never raw HTML), so an answer cannot inject markup.
 * An unclosed ``` (while the answer is still streaming) is shown as code already.
 */

export function CodeBlock({ lang, code }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  return (
    <div className="sc-code">
      <div className="sc-code__bar">
        <span>{lang || "code"}</span>
        <button type="button" onClick={copy} className="sc-code__copy">{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

/* Inline tokens rendered as React elements. */
function render(tokens, keyBase) {
  return tokens.map((t, k) => {
    const key = keyBase + "-" + k;
    switch (t.type) {
      case "text": return t.text;
      case "code": return <code key={key} className="sc-icode">{t.text}</code>;
      case "strong": return <strong key={key}>{render(t.children, key)}</strong>;
      case "em": return <em key={key}>{render(t.children, key)}</em>;
      case "del": return <del key={key}>{render(t.children, key)}</del>;
      case "link": return <a key={key} href={t.href} target="_blank" rel="noopener noreferrer">{render(t.children, key)}</a>;
      default: return null;
    }
  });
}
export const inline = (text, keyBase = "i") => render(tokenize(text), keyBase);

const withBreaks = (text, key) => text.split("\n").flatMap((l, j) => (j ? [<br key={key + "br" + j} />, ...inline(l, key + j)] : inline(l, key + j)));

export default function Markdown({ text }) {
  return (
    <div className="sc-md">
      {parseBlocks(text).map((b, n) => {
        const k = "b" + n;
        switch (b.type) {
          case "code": return <CodeBlock key={k} lang={b.lang} code={b.code} />;
          case "h": { const H = "h" + Math.min(6, b.level + 1); return <H key={k}>{inline(b.text, k)}</H>; }
          case "hr": return <hr key={k} />;
          case "quote": return <blockquote key={k}>{withBreaks(b.text, k)}</blockquote>;
          case "table": return (
            <div key={k} className="sc-table"><table>
              <thead><tr>{b.head.map((c, j) => <th key={j}>{inline(c, k + "h" + j)}</th>)}</tr></thead>
              <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, x) => <td key={x}>{inline(c, k + j + "c" + x)}</td>)}</tr>)}</tbody>
            </table></div>
          );
          case "ul": case "ol": {
            const L = b.type;
            return <L key={k} start={b.type === "ol" && b.start !== 1 ? b.start : undefined}>{b.items.map((it, j) => (
              <li key={j}>{inline(it.text, k + j)}{it.sub.length ? <ul>{it.sub.map((s, x) => <li key={x}>{inline(s, k + j + "s" + x)}</li>)}</ul> : null}</li>
            ))}</L>;
          }
          default: return <p key={k}>{withBreaks(b.text, k)}</p>;
        }
      })}
    </div>
  );
}

