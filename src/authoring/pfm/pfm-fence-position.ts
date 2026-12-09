import { countColumn } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import { parsePfmSyntax } from "./pfm-syntax";
import { walk } from "./pfm-tree";

function quoteDepth(cursor: Cursor) {
  const fence = cursor.index;
  let depth = 0;

  while (cursor.goto_parent()) {
    if (kind_to_string(cursor.kind) === "block_quote") depth += 1;
  }

  cursor.move_to(fence);

  return depth;
}

function findCodeLine(body: string, quotes: number) {
  const quotePrefix = new RegExp(`^(?:[ \t]*>[ \t]?){${quotes}}`);
  let blank: { end: number; width: number } | undefined;
  let offset = 0;

  for (const line of body.split("\n")) {
    const end = offset + line.length;
    offset = end + 1;
    const prefix = quotePrefix.exec(line);

    if (!prefix) continue;

    if (line.slice(prefix[0].length).trim()) return { kind: "content" as const, end };

    const width = countColumn(line, 4);

    if (!blank || width > blank.width) blank = { end, width };
  }

  if (blank) return { kind: "blank" as const, end: blank.end };
}

function containsInsertedText(fence: Cursor, position: number) {
  return fence.value_start <= position && position < fence.value_end;
}

function remainsInFence(fence: Cursor, position: number) {
  const { source, start, end } = fence;
  const typed = source.slice(0, position) + "x" + source.slice(position);
  const parsed = parsePfmSyntax(typed, []);

  if (Result.isFailure(parsed)) return false;

  let preserved = false;

  walk(parsed.value, (kind, cursor) => {
    if (cursor.start > start || cursor.end <= position) return false;

    if (kind !== "code_fence") return true;

    preserved =
      cursor.start === start && cursor.end === end + 1 && containsInsertedText(cursor, position);

    return false;
  });

  return preserved;
}

export function fencePosition(cursor: Cursor) {
  const { source, value_start: from, value_end: to } = cursor;

  if (from > to || source[from - 1] !== "\n") return undefined;

  // The parsed value includes its outer quote and list prefixes. Use the end
  // of a populated line so typing cannot displace its existing continuation.
  const line = findCodeLine(source.slice(from, to), quoteDepth(cursor));

  if (!line) return undefined;

  const position = from + line.end;

  if (line.kind === "content") return position;

  // Blank lines can omit list indentation. Check the widest authored blank
  // once to see if typing there would still leave it inside the same fence.
  return remainsInFence(cursor, position) ? position : undefined;
}
