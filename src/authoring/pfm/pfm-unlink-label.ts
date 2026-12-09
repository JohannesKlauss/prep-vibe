import { reader_text, SourceTextSource } from "@mdsvex/parse";
import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import type { RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import { detectNoteFormat } from "./note-protection";
import { parsePfmSyntax } from "./pfm-syntax";
import { protectPfm } from "./pfm-protection";
import { intersects, range, replaceRanges, type SourceRange, walk } from "./pfm-tree";

type InlineBacklink = { span: SourceRange; label: SourceRange };

const markdown = new MarkdownIt({ html: false, linkify: false });
const referenceMarkdown = new MarkdownIt({ html: true, linkify: false });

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

function appendText(output: Syntax[], value: SyntaxText) {
  const previous = output.at(-1);

  if (previous && "text" in previous) previous.text += value.text;
  else if (value.text) output.push(value);
}

function labelContent(
  cursor: Cursor,
  removedLinks: ReadonlySet<unknown>,
  ignored: ReadonlySet<string>,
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
    const metadata = cursor.meta();

    if (kind === "text") {
      appendText(output, { text: reader_text(cursor.buffer, text, cursor.index, undefined) });

      return;
    }

    if (kind === "link" && removedLinks.has(metadata?.href)) {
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

function pfmContent(source: NoteSource, proofLink?: ProofLink, ignored = new Set<string>()) {
  const cursor = readSyntax(source);

  const removedLinks = new Set(proofLink ? [proofLink.href] : []);

  return JSON.stringify(labelContent(cursor, removedLinks, ignored));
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

export function referenceContent(source: NoteSource) {
  const visible = visibleSource(source);

  try {
    // Include child bindings in image labels, which are flattened to text in rendered HTML.
    const commonMark = markdownContent(referenceMarkdown.parse(visible.markdownLf, {}));

    const pfm =
      detectNoteFormat(source.markdownLf) === "marked-pfm"
        ? pfmContent(visible, undefined, new Set(["definition", "line_break"]))
        : "";

    return JSON.stringify([commonMark, pfm]);
  } catch {
    // Keep definitions when the source cannot prove the surviving bindings.
  }
}

function taggedSource({ source, links }: UnlinkProof, { href, markedPfm }: ProofLink) {
  const { markdownLf } = source;
  const parsedLinks = new Set<number>();

  if (markedPfm)
    walk(readSyntax(source), (kind, cursor) => {
      if (kind === "link") parsedLinks.add(cursor.start);

      return true;
    });

  return replaceRanges(
    markdownLf,
    links.map(({ span, label }) => ({
      span,
      replace: () => {
        const text = markdownLf.slice(label.fromUtf16, label.toUtf16);

        // CommonMark accepts nested bracket labels that the PFM parser may leave literal.
        const authored =
          markedPfm && !parsedLinks.has(span.fromUtf16)
            ? text.replace(/(?<!\\)[[\]]/g, "\\$&")
            : text;

        return "[" + authored + "](" + href + ")";
      },
    })),
  );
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

export function unlinkLabelEdits(
  source: NoteSource,
  links: readonly InlineBacklink[],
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
    if (visiblyEquivalent({ source, cleaned: { markdownLf: cleaned }, links }))
      return edits.map((edit) => ({ ...edit, insertLf: "", lineEndings: [] }));
  } catch {
    // When the parser cannot confirm the effect, the confirmation requests manual removal.
  }
}
