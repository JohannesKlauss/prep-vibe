import * as v from "valibot";
import { markdownDestination, type MarkdownDestination } from "../../workspace/campaign-workspace";
import { blockAnchor, type BlockAnchor } from "../blocks/pfm-blocks";

export type EmbedReference = {
  destination: MarkdownDestination;
  target: { kind: "summary" } | { kind: "block"; anchor: BlockAnchor };
};

export function parseEmbedReference(
  label: string,
  args: Record<string, string>,
): EmbedReference | undefined {
  const parsed = v.safeParse(markdownDestination, args.destination);

  if (!parsed.success) {
    return undefined;
  }

  const destination = parsed.output;

  if (label === "Summary" && Object.keys(args).length === 1) {
    return { destination, target: { kind: "summary" } };
  }

  if (label !== "Block" || Object.keys(args).length !== 2) {
    return undefined;
  }

  const anchor = v.safeParse(blockAnchor, args.anchor);

  return anchor.success
    ? { destination, target: { kind: "block", anchor: anchor.output } }
    : undefined;
}

export function serializeEmbedReference({ destination, target }: EmbedReference) {
  return target.kind === "summary"
    ? `::NoteEmbed[Summary](destination="${destination}")`
    : `::NoteEmbed[Block](destination="${destination}", anchor="${target.anchor}")`;
}
