import type { ReactNode } from "react";
import React from "react";

const SAFE_LINK = /^(https?:|mailto:)/i;

function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < text.length) {
    const rest = text.slice(i);

    // Inline code
    if (rest.startsWith("`")) {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        nodes.push(<code key={key++}>{text.slice(i + 1, end)}</code>);
        i = end + 1;
        continue;
      }
    }

    // Links: [label](url)
    if (rest.startsWith("[")) {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
      if (m) {
        const href = SAFE_LINK.test(m[2]!) ? m[2]! : "#";
        nodes.push(
          <a key={key++} href={href} target="_blank" rel="noreferrer">
            {m[1]}
          </a>,
        );
        i += m[0].length;
        continue;
      }
    }

    // Bold
    if (rest.startsWith("**")) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        nodes.push(<strong key={key++}>{inline(text.slice(i + 2, end))}</strong>);
        i = end + 2;
        continue;
      }
    }

    // Italic (single asterisk; underscores are left alone so ids survive)
    if (rest.startsWith("*") && !rest.startsWith("**")) {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1) {
        nodes.push(<em key={key++}>{inline(text.slice(i + 1, end))}</em>);
        i = end + 1;
        continue;
      }
    }

    let j = i + 1;
    while (j < text.length && !"`[*".includes(text[j]!)) j++;
    nodes.push(text.slice(i, j));
    i = j;
  }

  return nodes;
}

function heading(level: number, text: string, key: number): ReactNode {
  switch (level) {
    case 1:
      return <h1 key={key}>{inline(text)}</h1>;
    case 2:
      return <h2 key={key}>{inline(text)}</h2>;
    case 3:
      return <h3 key={key}>{inline(text)}</h3>;
    default:
      return <h4 key={key}>{inline(text)}</h4>;
  }
}

/**
 * Small, dependency-free Markdown renderer for streaming agent replies.
 * It intentionally supports only the constructs agents actually use: headings,
 * lists, fenced code, inline code, bold/italic, links, quotes and rules.
 * Everything is rendered as React nodes (no raw HTML).
 */
export default function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code
    const fence = /^```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1];
      i++;
      const buf: string[] = [];
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        buf.push(lines[i]!);
        i++;
      }
      i++;
      blocks.push(
        <pre key={key++} className={lang ? `lang-${lang}` : undefined}>
          <code>{buf.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Headings
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(heading(h[1]!.length, h[2]!, key++));
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={key++} />);
      i++;
      continue;
    }

    // Lists
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i]!)) {
        const item = lines[i]!.replace(/^\s*([-*+]|\d+\.)\s+/, "");
        items.push(<li key={key++}>{inline(item)}</li>);
        i++;
      }
      blocks.push(ordered ? <ol key={key++}>{items}</ol> : <ul key={key++}>{items}</ul>);
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) {
        buf.push(lines[i]!.replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(<blockquote key={key++}>{inline(buf.join(" "))}</blockquote>);
      continue;
    }

    // Paragraph
    const buf = [line];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^(#{1,6}\s|```|>\s?|\s*([-*+]|\d+\.)\s)/.test(lines[i]!)
    ) {
      buf.push(lines[i]!);
      i++;
    }
    blocks.push(<p key={key++}>{inline(buf.join(" "))}</p>);
  }

  return <div className="md">{blocks}</div>;
}
