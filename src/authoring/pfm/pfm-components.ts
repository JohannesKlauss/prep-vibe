import type { Cursor } from "@mdsvex/parse/cursor";
import { Option } from "byenull";
import * as v from "valibot";
import { parseEmbedReference } from "../embeds/embed-reference";
import { resolveNoteLink } from "../note-links/note-destination";
import { range, type DirectiveSpan, type NoteContext } from "./pfm-tree";

const componentName = v.picklist(["NoteEmbed", "NpcStatBlock"]);
const componentArgs = v.record(v.string(), v.string());

const componentElement = v.object({
  tag: componentName,
  self_closing: v.literal(true),
  attributes: componentArgs,
});

const componentLeaf = v.object({
  name: componentName,
  args: componentArgs,
});

type ComponentHeader = {
  name: v.InferOutput<typeof componentName>;
  args: v.InferOutput<typeof componentArgs>;
  label?: string;
};

function occupiesLine({ source, start, end }: Cursor) {
  const before = source.lastIndexOf("\n", Math.max(0, start - 1));
  const after = source.indexOf("\n", end);

  return (
    !source.slice(before + 1, start).trim() &&
    !source.slice(end, after < 0 ? undefined : after).trim()
  );
}

function componentValue(
  { name, args, label }: ComponentHeader,
  context: NoteContext,
): DirectiveSpan["value"] | undefined {
  if (!label?.trim()) return;

  if (name === "NoteEmbed") {
    const embed = parseEmbedReference(label, args);

    return embed && { kind: "note-embed", label, embed };
  }

  const { note } = args;

  if (note && Object.keys(args).length === 1) {
    return {
      kind: "npc-stat-block",
      label,
      note: resolveNoteLink(context, note),
      destination: note,
    };
  }
}

function elementHeader(cursor: Cursor): ComponentHeader | undefined {
  const parsed = v.safeParse(componentElement, cursor.meta());

  if (!parsed.success || !occupiesLine(cursor)) return;

  const { tag: name, attributes } = parsed.output;

  if (name === "NoteEmbed") {
    return { name, args: attributes, label: attributes.anchor === undefined ? "Summary" : "Block" };
  }

  const { label, ...args } = attributes;

  return { name, args, label };
}

function leafHeader(cursor: Cursor): ComponentHeader | undefined {
  const parsed = v.safeParse(componentLeaf, cursor.meta());
  const label = cursor.source.slice(cursor.value_start, cursor.value_end);

  if (parsed.success && !label.includes("\n")) return { ...parsed.output, label };
}

export function readComponentSpan(
  cursor: Cursor,
  kind: "html" | "directive_leaf",
  context: NoteContext,
): DirectiveSpan | undefined {
  const header = kind === "html" ? elementHeader(cursor) : leafHeader(cursor);
  const value = header && componentValue(header, context);

  if (value) {
    const source = range(cursor.start, cursor.end);

    return {
      value,
      range: source,
      opening: source,
      title: source,
      body: Option.none(),
      closing: Option.none(),
    };
  }
}
