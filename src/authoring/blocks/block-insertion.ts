import { serializeEmbedReference, type EmbedReference } from "../embeds/embed-reference";
import { builtInBlockSource, type MarkdownBlock } from "./pfm-block-catalog";
import type { LocalBlock } from "./slash-choices";

export type InsertChoice =
  | { kind: "local"; block: LocalBlock }
  | { kind: "embed"; reference: EmbedReference };

export function blockForChoice(choice: InsertChoice): MarkdownBlock {
  if (choice.kind === "local") return builtInBlockSource(choice.block);

  return { kind: "embed", source: serializeEmbedReference(choice.reference) };
}

type InsertionLine = {
  from: number;
  to: number;
  queryStart: number;
  beforeQuery: string;
  previousLine?: string;
  nextLine?: string;
};

type PlacedBlock = {
  start: number;
  edit: { from: number; to: number; insert: string };
  selection: { anchor: number; head: number };
};

export function placeBlock(block: MarkdownBlock, line: InsertionLine): PlacedBlock {
  const blank = !line.beforeQuery.trim();
  const from = blank ? line.from : line.queryStart;
  const prefix = blank ? (line.previousLine?.trim() ? "\n" : "") : "\n\n";
  const suffix = line.nextLine === undefined ? "\n\n" : line.nextLine.trim() ? "\n" : "";
  const start = from + prefix.length;
  const after = start + block.source.length + 1;

  const selection =
    block.kind === "embed"
      ? { anchor: after, head: after }
      : { anchor: start + block.selection.fromUtf16, head: start + block.selection.toUtf16 };

  return { start, edit: { from, to: line.to, insert: prefix + block.source + suffix }, selection };
}
