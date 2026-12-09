import { reader_text, SourceTextSource } from "@mdsvex/parse";
import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import * as v from "valibot";
import type { RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import { detectNoteFormat } from "./note-protection";
import { referenceReader } from "./pfm-reference-reader";
import { parsePfmSyntax } from "./pfm-syntax";
import { protectPfm } from "./pfm-protection";
import {
  intersects,
  range,
  replaceRanges,
  type NoteContext,
  type SourceRange,
  walk,
} from "./pfm-tree";

type InlineBacklink = { span: SourceRange; label: SourceRange };

const markdown = new MarkdownIt({ html: false, linkify: false });
const referenceMarkdown = new MarkdownIt({ html: true, linkify: false });
const fenceOffsets = v.object({ info_start: v.number(), info_end: v.number() });

type NoteSource = Pick<Snapshot, "markdownLf">;

type UnlinkProof = { source: NoteSource; cleaned: NoteSource; links: readonly InlineBacklink[] };

type ProofLink = { href: string; markedPfm: boolean };

function visibleSource({ markdownLf }: NoteSource): NoteSource {
  const ranges = protectPfm(markdownLf).ranges;

  const visible = replaceRanges(
    markdownLf,
    ranges.map((span) => ({ span, replace: () => "" })),
  );

  return { markdownLf: visible ?? markdownLf };
}

function readSyntax({ markdownLf }: NoteSource) {
  const parsed = parsePfmSyntax(markdownLf, protectPfm(markdownLf).ranges);

  if (Result.isSuccess(parsed)) return parsed.value;

  throw parsed.error;
}

type SyntaxText = { text: string };

type Syntax = SyntaxText | SyntaxNode;

type SyntaxNode = {
  kind: number;
  extra: number;
  metadata: ReturnType<Cursor["meta"]>;
  body: Syntax[];
};

type LabelContentOptions = {
  unwrapLink?: (cursor: Cursor) => boolean;
  ignored?: ReadonlySet<string>;
  readMetadata?: (cursor: Cursor) => ReturnType<Cursor["meta"]>;
};

function appendText(output: Syntax[], value: SyntaxText) {
  const previous = output.at(-1);

  if (previous && "text" in previous) previous.text += value.text;
  else if (value.text) output.push(value);
}

function labelContent(
  cursor: Cursor,
  {
    unwrapLink = () => false,
    ignored = new Set<string>(),
    readMetadata = (cursor) => cursor.meta(),
  }: LabelContentOptions = {},
) {
  const text = new SourceTextSource(cursor.source);

  function readChildren(output: Syntax[]) {
    for (const index of cursor.children()) {
      cursor.move_to(index);
      const kind = kind_to_string(cursor.kind);

      if (!ignored.has(kind)) readNode(output, kind);
    }
  }

  function readNode(output: Syntax[], kind: string) {
    const metadata = readMetadata(cursor);

    if (kind === "text") {
      appendText(output, { text: reader_text(cursor.buffer, text, cursor.index, undefined) });

      return;
    }

    if (kind === "link" && unwrapLink(cursor)) {
      readChildren(output);

      return;
    }

    const node: SyntaxNode = { kind: cursor.kind, extra: cursor.extra, metadata, body: [] };
    const raw = cursor.text();
    readChildren(node.body);

    if (!node.body.length) appendText(node.body, { text: raw });

    if (kind !== "paragraph" || node.body.length) output.push(node);
  }

  const output: Syntax[] = [];
  readChildren(output);

  return output;
}

function pfmContent(source: NoteSource, proofLink?: ProofLink) {
  const cursor = readSyntax(source);
  const unwrapLink = proofLink ? (node: Cursor) => node.meta()?.href === proofLink.href : undefined;

  return JSON.stringify(labelContent(cursor, { unwrapLink }));
}

type MarkdownNode = {
  type: string;
  attrs: Token["attrs"];
  content: string;
  hidden: boolean;
  children?: MarkdownNode[];
};

function markdownContent(tokens: readonly Token[]): MarkdownNode[] {
  return tokens.map(({ type, attrs, content, hidden, children }) => ({
    type,
    attrs,
    content,
    hidden,
    children: children ? markdownContent(children) : undefined,
  }));
}

type RawBinding = {
  kind: "link" | "image";
  label: string;
  destination: ReturnType<Cursor["meta"]>;
};

function rawBindings(syntax: Cursor) {
  const bindings: RawBinding[] = [];

  walk(syntax, (kind, cursor) => {
    if (kind === "link" || kind === "image") {
      bindings.push({ kind, label: cursor.text(), destination: cursor.meta() });
    }

    return true;
  });

  return bindings;
}

function readerMetadata(cursor: Cursor): ReturnType<Cursor["meta"]> {
  const metadata = cursor.meta();

  if (!metadata) return;

  const { info_start, info_end, "data-marker": taskOffset, ...attributes } = metadata;
  const offsets = v.safeParse(fenceOffsets, { info_start, info_end });

  const sourceInfo = offsets.success
    ? cursor.source.slice(offsets.output.info_start, offsets.output.info_end)
    : undefined;

  // Fence info text and task availability stay meaningful when source offsets move.
  return {
    ...attributes,
    info: attributes.info ?? sourceInfo,
    "data-marker": v.is(v.number(), taskOffset) ? true : taskOffset,
  };
}

export function referenceContent(source: NoteSource, context: NoteContext) {
  try {
    // The editor masks concealed source. Reading can instead omit that text.
    const raw = rawBindings(readSyntax(source));
    const reading = referenceReader(source.markdownLf, context);

    if (Result.isFailure(reading)) return;

    const reader = reading.value;

    const displayed =
      reader.kind === "literal"
        ? reader.text
        : labelContent(reader.tree, {
            ignored: new Set(["definition", "line_break"]),
            readMetadata: readerMetadata,
          });

    if (detectNoteFormat(source.markdownLf) === "marked-pfm") {
      return JSON.stringify([raw, displayed]);
    }

    // Include child bindings in image labels, which are flattened to text in rendered HTML.
    const commonMark = markdownContent(
      referenceMarkdown.parse(visibleSource(source).markdownLf, {}),
    );

    return JSON.stringify([raw, displayed, commonMark]);
  } catch {
    // Keep definitions when the source cannot prove the surviving bindings.
  }
}

function proofLinkEdits({ span, label }: InlineBacklink, href: string, escapeLabel: boolean) {
  const close = { span: range(label.toUtf16, span.toUtf16), replace: () => "](" + href + ")" };

  if (!escapeLabel) return [close];

  // CommonMark accepts nested bracket labels that the PFM parser may leave literal.
  return [{ span: label, replace: (text: string) => text.replace(/(?<!\\)[[\]]/g, "\\$&") }, close];
}

function taggedSource({ source, links }: UnlinkProof, { href, markedPfm }: ProofLink) {
  const { markdownLf } = source;
  const parsedLinks = new Set<number>();

  if (markedPfm)
    walk(readSyntax(source), (kind, cursor) => {
      if (kind === "link") parsedLinks.add(cursor.start);

      return true;
    });

  const edits = links
    .flatMap((link) =>
      proofLinkEdits(link, href, markedPfm && !parsedLinks.has(link.span.fromUtf16)),
    )
    .sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);

  return replaceRanges(markdownLf, edits);
}

function visiblyEquivalent(proof: UnlinkProof) {
  const { source, cleaned } = proof;
  const markedPfm = detectNoteFormat(source.markdownLf) === "marked-pfm";

  const reflect = markedPfm
    ? pfmContent
    : ({ markdownLf }: NoteSource) => markdown.render(markdownLf);

  const before = reflect(visibleSource(source));
  const after = reflect(visibleSource(cleaned));
  const occupied = [source.markdownLf, before, after].join("\n");

  const taken = new Set(
    Array.from(occupied.matchAll(/\/prep-vibe-unlink-label-\d+-/g), ([href]) => href),
  );

  let suffix = 0;

  while (taken.has(`/prep-vibe-unlink-label-${suffix}-`)) suffix++;

  const proofLink = { href: `/prep-vibe-unlink-label-${suffix}-`, markedPfm };
  const tagged = taggedSource(proof, proofLink);

  if (tagged === undefined) return false;

  const visible = visibleSource({ markdownLf: tagged });

  if (markedPfm) return pfmContent(visible, proofLink) === after;

  const anchor = new RegExp('<a href="' + proofLink.href + '">([\\s\\S]*?)</a>', "g");
  const expected = markdown.render(visible.markdownLf).replace(anchor, "$1");

  return expected.replaceAll("<p></p>", "").trim() === after.trim();
}

function readerTree(source: NoteSource, context: NoteContext) {
  const read = referenceReader(source.markdownLf, context);

  if (Result.isSuccess(read) && read.value.kind === "pfm") return read.value;
}

function readerPreservesLabels({ source, cleaned, links }: UnlinkProof, context: NoteContext) {
  const before = readerTree(source, context);
  const after = readerTree(cleaned, context);

  if (!before || !after) return false;

  const pending = new Map(links.map(({ span }) => [span.fromUtf16, span.toUtf16]));
  const { toSource, tree } = before;

  function unwrapLink(cursor: Cursor) {
    const { fromUtf16, toUtf16 } = toSource(range(cursor.start, cursor.end));

    return pending.get(fromUtf16) === toUtf16 && pending.delete(fromUtf16);
  }

  const expected = labelContent(tree, { unwrapLink, readMetadata: readerMetadata });
  const afterContent = labelContent(after.tree, { readMetadata: readerMetadata });

  return pending.size === 0 && JSON.stringify(expected) === JSON.stringify(afterContent);
}

export function unlinkLabelEdits(
  source: NoteSource,
  links: readonly InlineBacklink[],
  readerContext?: NoteContext,
): RangeEdit[] | undefined {
  if (!links.length) return;

  const edits = links
    .flatMap(({ span, label }) => [
      range(span.fromUtf16, label.fromUtf16),
      range(label.toUtf16, span.toUtf16),
    ])
    .sort((a, b) => a.fromUtf16 - b.fromUtf16);

  const { ranges: protectedRanges } = protectPfm(source.markdownLf);

  if (
    edits.some(
      (edit) =>
        source.markdownLf.slice(edit.fromUtf16, edit.toUtf16).includes("\n") ||
        protectedRanges.some((protectedRange) => intersects(edit, protectedRange)),
    )
  )
    return;

  const cleaned = replaceRanges(
    source.markdownLf,
    edits.map((span) => ({ span, replace: () => "" })),
  );

  if (cleaned === undefined) return;

  try {
    const proof = { source, cleaned: { markdownLf: cleaned }, links };

    const verified = readerContext
      ? readerPreservesLabels(proof, readerContext)
      : visiblyEquivalent(proof);

    if (verified) return edits.map((edit) => ({ ...edit, insertLf: "", lineEndings: [] }));
  } catch {
    // When the parser cannot confirm the effect, the confirmation requests manual removal.
  }
}
