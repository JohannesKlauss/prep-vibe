import type { Cursor } from "@mdsvex/parse/cursor";
import { Option } from "byenull";
import * as v from "valibot";
import { parseEmbedReference } from "../embeds/embed-reference";
import { resolveNoteLink } from "../note-links/note-destination";
import { range, type DirectiveSpan, type NoteContext } from "./pfm-tree";

const component = v.object({
  tag: v.picklist(["NoteEmbed", "NpcStatBlock"]),
  self_closing: v.literal(true),
  attributes: v.record(v.string(), v.string()),
});

function occupiesLine({ source, start, end }: Cursor) {
  const before = source.lastIndexOf("\n", Math.max(0, start - 1));
  const after = source.indexOf("\n", end);

  return (
    !source.slice(before + 1, start).trim() &&
    !source.slice(end, after < 0 ? undefined : after).trim()
  );
}

function componentValue(
  { tag, attributes }: v.InferOutput<typeof component>,
  context: NoteContext,
): DirectiveSpan["value"] | undefined {
  if (tag === "NoteEmbed") {
    const label = attributes.anchor === undefined ? "Summary" : "Block";
    const embed = parseEmbedReference(label, attributes);

    return embed && { kind: "note-embed", label, embed };
  }

  const { note, label } = attributes;

  if (note && label?.trim() && Object.keys(attributes).length === 2) {
    return {
      kind: "npc-stat-block",
      label,
      note: resolveNoteLink(context, note),
      destination: note,
    };
  }
}

export function readComponentSpan(cursor: Cursor, context: NoteContext): DirectiveSpan | undefined {
  const metadata = cursor.meta();

  const parsed = v.safeParse(component, {
    tag: metadata?.tag,
    self_closing: metadata?.self_closing,
    attributes: metadata?.attributes,
  });

  if (!parsed.success || !occupiesLine(cursor)) return;

  const value = componentValue(parsed.output, context);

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
