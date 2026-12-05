import * as v from "valibot";
import { markdownDestination } from "./campaign-workspace";
import { blockAnchor, type BlockAnchor } from "./pfm-blocks";

export type EmbedReference = {
  destination: v.InferOutput<typeof markdownDestination>;
  target: { kind: "summary" } | { kind: "block"; anchor: BlockAnchor };
};

export function parseEmbedReference(
  label: string,
  args: Record<string, string>,
): EmbedReference | undefined {
  const parsed = v.safeParse(markdownDestination, args.destination);

  if (!parsed.success) return;

  const destination = parsed.output;

  if (label === "Summary" && Object.keys(args).length === 1) {
    return { destination, target: { kind: "summary" } };
  }

  const anchor = v.safeParse(blockAnchor, args.anchor);

  if (label === "Block" && Object.keys(args).length === 2 && anchor.success) {
    return { destination, target: { kind: "block", anchor: anchor.output } };
  }
}

export function serializeEmbedReference({ destination, target }: EmbedReference) {
  return target.kind === "summary"
    ? `::NoteEmbed[Summary](destination="${destination}")`
    : `::NoteEmbed[Block](destination="${destination}", anchor="${target.anchor}")`;
}
