import type { Cursor } from "@mdsvex/parse/cursor";
import { Option } from "byenull";
import * as v from "valibot";
import { resolveNoteLink } from "./pfm-links";
import { range, walk, type Directive, type DirectiveSpan, type NoteContext } from "./pfm-tree";

export const directiveKinds = new Set([
  "directive_container",
  "directive_leaf",
  "directive_inline",
]);

const argsSchema = v.record(v.string(), v.string());

function calloutTone(args: Record<string, string>) {
  if (Object.keys(args).some((key) => key !== "kind")) {
    return undefined;
  }

  const tone = args.kind ?? "info";

  return tone === "info" || tone === "warning" ? tone : undefined;
}

function readDirective(
  name: string,
  label: string,
  args: Record<string, string>,
  context: NoteContext,
): Directive | undefined {
  switch (name) {
    case "NpcStatBlock":
      return args.note && Object.keys(args).length === 1
        ? { kind: "npc-stat-block", label, note: resolveNoteLink(context, args.note) }
        : undefined;
    case "Callout": {
      const tone = calloutTone(args);

      return tone ? { kind: "callout", label, tone } : undefined;
    }

    case "Timeline":
      return Object.keys(args).length === 0 ? { kind: "timeline", label } : undefined;
  }
}

function directiveValue(cursor: Cursor, context: NoteContext) {
  const meta = cursor.meta();
  const name = v.safeParse(v.string(), meta?.name);
  const args = v.safeParse(argsSchema, meta?.args ?? {});

  if (!name.success || !args.success) {
    return undefined;
  }

  const label = cursor.source.slice(cursor.value_start, cursor.value_end);

  return label ? readDirective(name.output, label, args.output, context) : undefined;
}

function childrenEndBefore(cursor: Cursor, end: number) {
  let valid = true;

  walk(cursor, (_, child) => {
    valid &&= child.end <= end;

    return false;
  });

  return valid;
}

function containerRanges(cursor: Cursor, openingEnd: number) {
  const { start, end, source } = cursor;
  const contentEnd = end - Number(source[end - 1] === "\n");
  const closerStart = source.lastIndexOf("\n", contentEnd - 1) + 1;

  if (closerStart <= openingEnd) {
    return undefined;
  }

  const closer = /^[ \t]*(?:(?:>[ \t]*)*)(:{3,})[ \t]*$/.exec(
    source.slice(closerStart, contentEnd),
  );

  const openCount = /^:+/.exec(source.slice(start, openingEnd))?.[0].length ?? 0;

  if (!closer || closer[1].length < openCount) {
    return undefined;
  }

  if (!childrenEndBefore(cursor, closerStart)) {
    return undefined;
  }

  return {
    body: Option.some(range(openingEnd + 1, closerStart)),
    closing: Option.some(range(closerStart, contentEnd)),
  };
}

export function readDirectiveSpan(
  cursor: Cursor,
  kind: string,
  context: NoteContext,
): DirectiveSpan | undefined {
  if (kind === "directive_inline") {
    return undefined;
  }

  const value = directiveValue(cursor, context);

  if (!value || (kind === "directive_leaf") !== (value.kind === "npc-stat-block")) {
    return undefined;
  }

  const outer = range(cursor.start, cursor.end);
  const newline = cursor.source.indexOf("\n", cursor.start);
  const openingEnd = newline < 0 ? cursor.end : Math.min(newline, cursor.end);
  const opening = range(cursor.start, openingEnd);

  if (kind === "directive_leaf") {
    return { value, range: outer, opening, body: Option.none(), closing: Option.none() };
  }

  const contents = containerRanges(cursor, openingEnd);

  return contents ? { value, range: outer, opening, ...contents } : undefined;
}
