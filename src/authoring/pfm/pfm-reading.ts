import { Result } from "@praha/byethrow";
import type { ParsePlugin } from "@mdsvex/parse";
import { readingPlugin, type ReadingDecoration } from "./pfm-reading-plugin";
import { renderPfmRegions } from "./pfm-render-regions";
import { suppressStatTitle } from "../blocks/pfm-block-catalog";
import {
  replaceRanges,
  type AuthoredDirective,
  type NoteContext,
  type PfmProjection,
} from "./pfm-tree";
import type { PfmContent } from "./pfm-content-regions";
import type { PfmSourceError } from "./pfm-syntax";

type ReadingInput =
  | { kind: "pfm"; safeSource: string; plugins: ParsePlugin[] }
  | { kind: "literal"; text: string };

type PositionedDecoration = { start: number; decoration: ReadingDecoration };

function readingDecorations(projection: PfmProjection, context: NoteContext) {
  const decorations: PositionedDecoration[] = [];

  const title =
    context.title ?? context.campaign.notes.find((note) => note.path === context.path)?.title;

  for (const { value, opening } of projection.directives) {
    if (!("body" in value)) continue;

    decorations.push({
      start: opening.fromUtf16,
      decoration: {
        kind: "heading",
        layout: value.kind,
        repeatsTitle: suppressStatTitle(value, title),
      },
    });

    const fieldList = fieldListDecoration(value);

    if (fieldList) decorations.push(fieldList);
  }

  for (const item of projection.blocks) {
    if (item.kind === "list-item" && item.task) {
      decorations.push({
        start: item.range.fromUtf16,
        decoration: { kind: "task", markerFrom: item.task.range.fromUtf16 },
      });
    }
  }

  return new Map(decorations.map(({ start, decoration }) => [start, decoration]));
}

function fieldListDecoration(value: AuthoredDirective): PositionedDecoration | undefined {
  if (!("reference" in value) || value.reference.kind !== "fields") {
    return undefined;
  }

  const fields = value.reference;

  return {
    start: fields.list.fromUtf16,
    decoration: { kind: "fields", layout: value.kind, count: fields.rows.length },
  };
}

function literalReading(markdownLf: string, projection: PfmProjection): ReadingInput {
  const text = replaceRanges(
    markdownLf,
    projection.protected.map((span) => ({
      span,
      replace: (value) => value.replace(/[^\n]/g, " "),
    })),
  );

  return { kind: "literal", text: text ?? "" };
}

export function prepareReading(
  markdownLf: string,
  syntax: Result.Result<PfmContent, PfmSourceError>,
  projection: PfmProjection,
  context: NoteContext,
) {
  const content: ReadingInput = Result.isFailure(syntax)
    ? literalReading(markdownLf, projection)
    : {
        kind: "pfm",
        safeSource: syntax.value.tree.source,
        plugins: [
          renderPfmRegions(markdownLf, syntax.value, projection.blockPreviews, context.path),
          readingPlugin(readingDecorations(projection, context)),
        ],
      };

  return { content };
}
