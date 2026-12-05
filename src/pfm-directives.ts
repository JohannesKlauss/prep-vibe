import { kind_to_string } from "@mdsvex/parse/utils";
import type { Cursor } from "@mdsvex/parse/cursor";
import { Option } from "byenull";
import * as v from "valibot";
import { readReferenceBody } from "./pfm-fields";
import { resolveNoteLink } from "./pfm-links";
import {
  range,
  walk,
  type AuthoredDirective,
  type Directive,
  type DirectiveSpan,
  type SourceRange,
  type NoteContext,
} from "./pfm-tree";

export const directiveKinds = new Set([
  "directive_container",
  "directive_leaf",
  "directive_inline",
]);

const headerSchema = v.object({
  name: v.string(),
  args: v.optional(v.record(v.string(), v.string()), {}),
});

function calloutTone(args: Record<string, string>) {
  if (Object.keys(args).some((key) => key !== "kind")) {
    return undefined;
  }

  const tone = args.kind ?? "info";

  return tone === "info" || tone === "warning" ? tone : undefined;
}

function directiveHeader(cursor: Cursor) {
  const meta = v.safeParse(headerSchema, cursor.meta());

  if (!meta.success) {
    return undefined;
  }

  const label = cursor.source.slice(cursor.value_start, cursor.value_end);

  return /^[^\n]*\S[^\n]*$/.test(label) ? { ...meta.output, label } : undefined;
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
    body: range(openingEnd + 1, closerStart),
    closing: range(closerStart, contentEnd),
  };
}

const fieldDirectiveNames = new Map<string, "stat-sheet" | "info-box">([
  ["StatSheet", "stat-sheet"],
  ["InfoBox", "info-box"],
]);

function readAuthoredBody(
  cursor: Cursor,
  { name, label, args }: NonNullable<ReturnType<typeof directiveHeader>>,
  body: SourceRange,
): AuthoredDirective | undefined {
  if (
    Object.keys(args).length ||
    !/^[ \t]*$/.test(cursor.source.slice(cursor.value_end + 1, body.fromUtf16 - 1))
  ) {
    return undefined;
  }

  if (name === "ReadAloud") {
    return { kind: "read-aloud", label, body };
  }

  const kind = fieldDirectiveNames.get(name);

  return kind ? { kind, label, body, reference: readReferenceBody(cursor, body) } : undefined;
}

export function readAuthoredDirective(cursor: Cursor): Option.Option<AuthoredDirective> {
  const header = directiveHeader(cursor);

  const contents =
    kind_to_string(cursor.kind) === "directive_container"
      ? containerRanges(cursor, openingEnd(cursor))
      : undefined;

  const value = header && contents && readAuthoredBody(cursor, header, contents.body);

  return value ? Option.some(value) : Option.none();
}

function openingEnd(cursor: Cursor) {
  const newline = cursor.source.indexOf("\n", cursor.start);

  return newline < 0 ? cursor.end : Math.min(newline, cursor.end);
}

type DirectiveHeader = NonNullable<ReturnType<typeof directiveHeader>>;

function readContainerValue(
  cursor: Cursor,
  header: DirectiveHeader,
  body: SourceRange,
): Directive | undefined {
  switch (header.name) {
    case "Callout": {
      const tone = calloutTone(header.args);

      return tone ? { kind: "callout", label: header.label, tone } : undefined;
    }

    case "Timeline":
      return Object.keys(header.args).length === 0
        ? { kind: "timeline", label: header.label }
        : undefined;

    default:
      return readAuthoredBody(cursor, header, body);
  }
}

function readNpcLeaf(header: DirectiveHeader, context: NoteContext): Directive | undefined {
  const { name, label, args } = header;

  return name === "NpcStatBlock" && args.note && Object.keys(args).length === 1
    ? { kind: "npc-stat-block", label, note: resolveNoteLink(context, args.note) }
    : undefined;
}

export function readEmbedPreview(cursor: Cursor, kind: string, context: NoteContext) {
  if (kind !== "directive_leaf") return undefined;

  const header = directiveHeader(cursor);

  if (
    header?.name !== "NoteEmbed" ||
    header.label !== "Summary" ||
    !header.args.destination ||
    Object.keys(header.args).length !== 1
  ) {
    return undefined;
  }

  const target = resolveNoteLink(context, header.args.destination);

  const note =
    target.kind === "campaign-note"
      ? context.campaign.notes.find(({ path }) => path === target.path)
      : undefined;

  return { range: range(cursor.start, cursor.end), label: note?.title ?? header.label };
}

export function readDirectiveSpan(
  cursor: Cursor,
  kind: string,
  context: NoteContext,
): DirectiveSpan | undefined {
  const header = directiveHeader(cursor);

  if (!header || kind === "directive_inline") {
    return undefined;
  }

  const outer = range(cursor.start, cursor.end);
  const opening = range(cursor.start, openingEnd(cursor));
  const title = range(cursor.value_start, cursor.value_end);

  if (kind === "directive_leaf") {
    const value = readNpcLeaf(header, context);

    return value
      ? { value, range: outer, opening, title, body: Option.none(), closing: Option.none() }
      : undefined;
  }

  const contents = containerRanges(cursor, opening.toUtf16);

  if (!contents) {
    return undefined;
  }

  const value = readContainerValue(cursor, header, contents.body);

  return value
    ? {
        value,
        range: outer,
        opening,
        title,
        body: Option.some(contents.body),
        closing: Option.some(contents.closing),
      }
    : undefined;
}
