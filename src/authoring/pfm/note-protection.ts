import { markdown } from "@codemirror/lang-markdown";
import { readFrontmatter } from "../../campaign/notes/note-document";

export type HiddenRange = { from: number; to: number };

export const pfmMarker = "<!-- prep-vibe: pfm-v1 -->";

export function metadataEnd(source: string): number {
  const end = readFrontmatter(source)?.end ?? 0;

  return end ? end + Number(source[end] === "\n") : 0;
}

export function markerEnd(source: string): number {
  const after = metadataEnd(source);
  const marker = /^(?:[ \t]*\n)*<!-- prep-vibe: pfm-v1 -->(?:\n|$)/.exec(source.slice(after));

  return marker ? after + marker[0].length : 0;
}

export function detectNoteFormat(source: string) {
  return markerEnd(source) ? "marked-pfm" : "needs-choice";
}

const notes = markdown({ pasteURLAsLink: false });

type NoteBody = { source: string; start: number };

function escaped({ source }: NoteBody, offset: number) {
  let index = offset;

  while (source[index - 1] === "\\") {
    index -= 1;
  }

  return (offset - index) % 2 !== 0;
}

const htmlCommentNodes = new Set(["Comment", "CommentBlock"]);
const literalNodes = new Set(["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock", "HTMLTag"]);

function markdownRanges({ source, start: offset }: NoteBody) {
  const comments: HiddenRange[] = [];
  const literal: HiddenRange[] = [];

  notes.language.parser.parse(source.slice(offset)).iterate({
    enter({ name, from, to }) {
      const start = offset + from;
      const end = offset + to;

      if (literalNodes.has(name)) {
        literal.push({ from: start, to: end });

        return false;
      }

      if (htmlCommentNodes.has(name)) {
        const match = /^<!--[\s\S]*?-->/.exec(source.slice(start, end));

        if (match) {
          comments.push({ from: start, to: start + match[0].length });
        }
      }
    },
  });

  return { comments, literal };
}

function percentComments(body: NoteBody, ignored: HiddenRange[]) {
  const { source, start } = body;
  const ranges: HiddenRange[] = [];
  // Comments can span paragraphs. Pair delimiters outside code and HTML.
  let index = 0;
  let opening: number | undefined;

  for (const match of source.slice(start).matchAll(/%%/g)) {
    const pos = start + match.index;

    while (ignored[index]?.to <= pos) {
      index += 1;
    }

    if (ignored[index]?.from <= pos || escaped(body, pos)) {
      continue;
    }

    if (opening === undefined) {
      opening = pos;
    } else {
      ranges.push({ from: opening, to: pos + 2 });
      opening = undefined;
    }
  }

  return ranges;
}

// The outer range owns any overlapping inner syntax.
export function disjointRanges(ranges: HiddenRange[], start: number) {
  ranges.sort((a, b) => a.from - b.from || b.to - a.to);
  const distinct: HiddenRange[] = [];

  for (const item of ranges) {
    if (item.from >= (distinct.at(-1)?.to ?? start)) {
      distinct.push(item);
    }
  }

  return distinct;
}

export function protectedComments(source: string): HiddenRange[] {
  const body = { source, start: markerEnd(source) || metadataEnd(source) };
  const { comments, literal } = markdownRanges(body);
  const ignored = [...comments, ...literal].sort((a, b) => a.from - b.from);

  return disjointRanges([...comments, ...percentComments(body, ignored)], 0);
}

export function wholeCommentLine(source: string, range: HiddenRange): HiddenRange {
  const from = range.from === 0 ? 0 : source.lastIndexOf("\n", range.from - 1) + 1;
  const next = source.indexOf("\n", range.to);
  const to = next < 0 ? source.length : next;

  return !source.slice(from, range.from).trim() && !source.slice(range.to, to).trim()
    ? { from, to: Math.min(to + 1, source.length) }
    : range;
}
