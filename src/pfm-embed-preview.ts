import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import { resolveNoteLink } from "./pfm-links";
import { range, type NoteContext } from "./pfm-tree";

const embedReference = v.object({
  name: v.literal("NoteEmbed"),
  args: v.strictObject({
    destination: v.pipe(v.string(), v.nonEmpty()),
    anchor: v.optional(v.pipe(v.string(), v.uuid())),
  }),
});

function embedDestination(cursor: Cursor, kind: string) {
  if (kind !== "directive_leaf") return undefined;

  const header = v.safeParse(embedReference, cursor.meta());

  if (!header.success) return undefined;

  const label = cursor.source.slice(cursor.value_start, cursor.value_end);
  const { destination, anchor } = header.output.args;

  return label === (anchor ? "Block" : "Summary") ? { destination, label } : undefined;
}

export function readEmbedPreview(cursor: Cursor, kind: string, context: NoteContext) {
  const embed = embedDestination(cursor, kind);

  if (!embed) return undefined;

  const target = resolveNoteLink(context, embed.destination);

  const note =
    target.kind === "campaign-note"
      ? context.campaign.notes.find(({ path }) => path === target.path)
      : undefined;

  return { range: range(cursor.start, cursor.end), label: note?.title ?? embed.label };
}
