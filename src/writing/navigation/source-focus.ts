import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { resolveBlockAnchor, type BlockTarget, type PfmDocument } from "../../authoring/pfm/pfm";
import { structuredFields } from "../../authoring/pfm/pfm-field-positions";
import { intersects, range, type SourceRange } from "../../authoring/pfm/pfm-tree";
import type { SourceTarget } from "../../authoring/note-links/source-target";
import type { WorkspaceError } from "../../workspace/campaign-workspace";
import type { TabId } from "../note-tabs/tab-transitions";

export type SourceFocus = Omit<Extract<SourceTarget, { kind: "block" }>, "kind"> & {
  tab: TabId;
  requestId: number;
};

export type SourceFocusOutcome =
  | { kind: "focused" }
  | { kind: "missing-block" | "ambiguous-block" | "superseded" }
  | { kind: "failed"; error: WorkspaceError };

export function resolveSourceFocus(source: PfmDocument, intent: SourceFocus) {
  return Result.pipe(
    resolveBlockAnchor(source.projection.passages, intent.anchor),
    Result.mapError(() => "ambiguous-block" as const),
  );
}

function sectionBodyPosition(source: PfmDocument, target: BlockTarget) {
  const newline = source.markdownLf.indexOf("\n", target.focusFromUtf16);

  if (newline >= 0) return source.editableTextStart(range(newline + 1, target.range.toUtf16));
}

function blankBodyPosition(source: PfmDocument, body: SourceRange) {
  const markdown = source.markdownLf.slice(body.fromUtf16, body.toUtf16);

  const unavailable = [
    ...source.protection.ranges,
    ...source.projection.verbatim,
    ...source.projection.literal,
  ];

  for (const match of markdown.matchAll(/^[ \t]*\n/gm)) {
    const start = body.fromUtf16 + match.index;
    const end = start + match[0].length;
    const line = range(start, end);

    if (!unavailable.some((span) => intersects(span, line))) return end - 1;
  }
}

function directivePosition(source: PfmDocument, target: BlockTarget) {
  const directive = source.projection.directives.find(
    ({ title }) => title.fromUtf16 === target.focusFromUtf16,
  );

  // Component directives store their whole wrapper as the title span.
  if (!directive || Option.isNone(directive.body)) return undefined;

  const field = structuredFields(directive.value)?.rows[0]?.value;
  const fieldPosition = field && source.editableTextStart(field);

  return (
    fieldPosition ??
    source.editableTextStart(directive.body.value) ??
    blankBodyPosition(source, directive.body.value) ??
    directive.title.fromUtf16
  );
}

export function sourceFocusPosition(source: PfmDocument, target: BlockTarget) {
  switch (target.kind) {
    case "directive":
      return directivePosition(source, target);
    case "paragraph":
      return source.editableTextStart(target.range);
    case "section":
      return (
        sectionBodyPosition(source, target) ??
        source.editableTextStart(target.range) ??
        emptyHeadingPosition(source, target)
      );
  }
}

function emptyHeadingPosition(source: PfmDocument, target: BlockTarget) {
  // Only headings with an authored separator between the marker and content
  // are projected as editable. Typing next to a bare ## would remove the heading.
  const heading = source.projection.blocks.find(
    (block) => block.kind === "heading" && block.content.fromUtf16 === target.focusFromUtf16,
  );

  return heading && target.focusFromUtf16;
}
