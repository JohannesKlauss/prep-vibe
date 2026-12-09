import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { resolveBlockAnchor, type BlockTarget, type PfmDocument } from "../../authoring/pfm/pfm";
import { structuredFields } from "../../authoring/pfm/pfm-field-positions";
import { range, visibleInlineStart, type SourceRange } from "../../authoring/pfm/pfm-tree";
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

function firstPassage(source: PfmDocument, body: SourceRange) {
  return source
    .readPassages()
    .find(({ range }) => body.fromUtf16 <= range.fromUtf16 && range.toUtf16 <= body.toUtf16)?.range;
}

function blockBody(source: PfmDocument, target: BlockTarget) {
  const { toUtf16 } = target.range;

  if (target.kind === "section") {
    const newline = source.markdownLf.indexOf("\n", target.focusFromUtf16);

    return newline >= 0 ? firstPassage(source, range(newline + 1, toUtf16)) : undefined;
  }

  const directive = source.projection.directives.find(
    ({ title }) => title.fromUtf16 === target.focusFromUtf16,
  );

  if (directive && Option.isSome(directive.body)) {
    return (
      structuredFields(directive.value)?.rows[0]?.value ??
      firstPassage(source, directive.body.value)
    );
  }
}

export function sourceFocusPosition(source: PfmDocument, target: BlockTarget) {
  const body = target.kind === "paragraph" ? undefined : blockBody(source, target);
  const content = body ?? range(target.focusFromUtf16, target.range.toUtf16);

  const opening = source.projection.blocks.find(
    ({ range }) => range.fromUtf16 === content.fromUtf16,
  );

  const from =
    opening?.kind === "heading"
      ? opening.content.fromUtf16
      : opening?.kind === "list-item"
        ? (opening.task?.range.toUtf16 ?? opening.marker.toUtf16)
        : content.fromUtf16;

  return visibleInlineStart(source.projection, range(from, content.toUtf16));
}
