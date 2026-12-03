import { markdown } from "@codemirror/lang-markdown";
import { frontmatterEnd } from "./note-document";

export type HiddenRange = { from: number; to: number };

export const pfmMarker = "<!-- prep-vibe: pfm-v1 -->";

export function metadataEnd(source: string): number {
  const end = frontmatterEnd(source);

  return end ? end + Number(source[end] === "\n") : 0;
}

export function markerEnd(source: string): number {
  const after = metadataEnd(source);
  const marker = /^(?:[ \t]*\n)*<!-- prep-vibe: pfm-v1 -->(?:\n|$)/.exec(source.slice(after));

  return marker ? after + marker[0].length : 0;
}

const notes = markdown({ pasteURLAsLink: false });

function escaped(source: string, offset: number) {
  let index = offset;

  while (source[index - 1] === "\\") {
    index -= 1;
  }

  return (offset - index) % 2 !== 0;
}

export function protectedComments(source: string): HiddenRange[] {
  const ranges: HiddenRange[] = [];
  const literal: HiddenRange[] = [];
  const after = markerEnd(source) || metadataEnd(source);

  notes.language.parser.parse(source.slice(after)).iterate({
    enter({ name, from, to }) {
      if (name === "Comment" || name === "CommentBlock") {
        const match = /^<!--[\s\S]*?-->/.exec(source.slice(after + from, after + to));

        if (match) {
          ranges.push({ from: after + from, to: after + from + match[0].length });
        }
      }

      if (["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock", "HTMLTag"].includes(name)) {
        literal.push({ from: after + from, to: after + to });

        return false;
      }
    },
  });

  // Comments can span paragraphs. Pair delimiters outside code and HTML.
  const ignored = [...ranges, ...literal].sort((a, b) => a.from - b.from);
  let index = 0;
  let opening: number | undefined;

  for (const match of source.slice(after).matchAll(/%%/g)) {
    const pos = after + match.index;

    while (ignored[index]?.to <= pos) {
      index += 1;
    }

    if (ignored[index]?.from <= pos || escaped(source, pos)) {
      continue;
    }

    if (opening === undefined) {
      opening = pos;
    } else {
      ranges.push({ from: opening, to: pos + 2 });
      opening = undefined;
    }
  }

  ranges.sort((a, b) => a.from - b.from || b.to - a.to);

  // A multiline comment can contain an HTML comment. The outer span owns it.
  const distinct: HiddenRange[] = [];

  for (const item of ranges) {
    if (item.from >= (distinct.at(-1)?.to ?? 0)) {
      distinct.push(item);
    }
  }

  return distinct;
}

export function wholeCommentLine(source: string, range: HiddenRange): HiddenRange {
  const from = range.from === 0 ? 0 : source.lastIndexOf("\n", range.from - 1) + 1;
  const next = source.indexOf("\n", range.to);
  const to = next < 0 ? source.length : next;

  return !source.slice(from, range.from).trim() && !source.slice(range.to, to).trim()
    ? { from, to: Math.min(to + 1, source.length) }
    : range;
}
