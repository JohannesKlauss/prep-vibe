import { range, type SourceRange } from "../../authoring/pfm/pfm-tree";
import type { MarkdownDestination, RangeEdit } from "../../workspace/campaign-workspace";
import { readFrontmatter } from "../notes/note-document";
import { readYamlProperties } from "../notes/note-properties";
import { editableNoteParentScalar } from "../note-parents/note-parent-source";

type ScalarToken = NonNullable<ReturnType<typeof editableNoteParentScalar>>;

function blockScalarSpan(token: Extract<ScalarToken, { type: "block-scalar" }>, original: string) {
  if (token.source.trim() !== original) return;

  const newline = token.props.find(({ type }) => type === "newline");

  if (!newline || !("source" in newline)) return;

  const start = newline.offset + newline.source.length + token.source.indexOf(original);

  return range(start, start + original.length);
}

function scalarSpan(token: ScalarToken, original: string): SourceRange | undefined {
  if (token.type === "block-scalar") return blockScalarSpan(token, original);

  const quoted = token.type === "single-quoted-scalar" || token.type === "double-quoted-scalar";
  const padding = Number(quoted);

  if (!token.source.includes("\n"))
    return range(token.offset + padding, token.offset + token.source.length - padding);
}

export function retargetNoteParent(
  markdownLf: string,
  original: string,
  destination: MarkdownDestination,
): RangeEdit | undefined {
  const frontmatter = readFrontmatter(markdownLf);

  if (frontmatter?.format !== "yaml") return;

  const yaml = readYamlProperties(frontmatter.header);
  const token = yaml && editableNoteParentScalar(yaml);

  if (!token) return;

  const span = scalarSpan(token, original);

  if (!span) return;

  const plain = token.type === "scalar";
  const insertLf = plain && destination.startsWith("%") ? `./${destination}` : destination;

  return {
    fromUtf16: frontmatter.start + span.fromUtf16,
    toUtf16: frontmatter.start + span.toUtf16,
    insertLf,
    lineEndings: [],
  };
}
