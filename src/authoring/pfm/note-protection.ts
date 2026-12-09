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

export function wholeCommentLine(source: string, range: HiddenRange): HiddenRange {
  const from = range.from === 0 ? 0 : source.lastIndexOf("\n", range.from - 1) + 1;
  const next = source.indexOf("\n", range.to);
  const to = next < 0 ? source.length : next;

  return !source.slice(from, range.from).trim() && !source.slice(range.to, to).trim()
    ? { from, to: Math.min(to + 1, source.length) }
    : range;
}
