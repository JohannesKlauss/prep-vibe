import type { Cursor } from "@mdsvex/parse/cursor";
import { Option } from "byenull";
import * as v from "valibot";
import { parseEmbedReference } from "../embeds/embed-reference";
import { resolveNoteLink } from "../note-links/note-destination";
import { range, type DirectiveSpan, type PfmReferenceContext, type SourceRange } from "./pfm-tree";
import { readComponentLine, type ComponentLine } from "./pfm-component-line";
import { componentDestinationPath } from "./pfm-destination-path";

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

export type ComponentSpan = DirectiveSpan & { line?: ComponentLine; destinationPath?: SourceRange };

function componentValue(
  { name, args, label }: ComponentHeader,
  context: PfmReferenceContext,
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

  if (!parsed.success) return;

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
  context: PfmReferenceContext,
): ComponentSpan | undefined {
  const header = kind === "html" ? elementHeader(cursor) : leafHeader(cursor);
  const value = header && componentValue(header, context);

  if (value) {
    const source = range(cursor.start, cursor.end);
    const line = readComponentLine(cursor);

    if (kind === "html" && !line) return;

    return {
      value,
      range: source,
      line,
      destinationPath:
        value.kind === "note-embed"
          ? componentDestinationPath(cursor, kind, "destination", value.embed.destination)
          : value.kind === "npc-stat-block"
            ? componentDestinationPath(cursor, kind, "note", value.destination)
            : undefined,
      opening: source,
      title: source,
      body: Option.none(),
      closing: Option.none(),
    };
  }
}
