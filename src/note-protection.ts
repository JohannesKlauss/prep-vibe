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

export const noteMarkdown = markdown({
  pasteURLAsLink: false,
  extensions: {
    defineNodes: ["ObsidianComment"],
    parseInline: [
      {
        name: "ObsidianComment",
        after: "Escape",
        parse(context, next, pos) {
          if (next !== 37 || context.char(pos + 1) !== 37) {
            return -1;
          }

          const end = context.slice(pos + 2, context.end).indexOf("%%");

          return end < 0
            ? -1
            : context.addElement(context.elt("ObsidianComment", pos, pos + end + 4));
        },
      },
    ],
  },
});

export function protectedComments(source: string): HiddenRange[] {
  const ranges: HiddenRange[] = [];
  const after = markerEnd(source) || metadataEnd(source);

  noteMarkdown.language.parser.parse(source.slice(after)).iterate({
    enter({ name, from, to }) {
      if (name === "ObsidianComment") {
        ranges.push({ from: after + from, to: after + to });
      }

      if (name === "Comment" || name === "CommentBlock") {
        const match = /^<!--[\s\S]*?-->/.exec(source.slice(after + from, after + to));

        if (match) {
          ranges.push({ from: after + from, to: after + from + match[0].length });
        }
      }
    },
  });

  return ranges;
}

export function wholeCommentLine(source: string, range: HiddenRange): HiddenRange {
  const from = range.from === 0 ? 0 : source.lastIndexOf("\n", range.from - 1) + 1;
  const next = source.indexOf("\n", range.to);
  const to = next < 0 ? source.length : next;

  return !source.slice(from, range.from).trim() && !source.slice(range.to, to).trim()
    ? { from, to: Math.min(to + 1, source.length) }
    : range;
}
