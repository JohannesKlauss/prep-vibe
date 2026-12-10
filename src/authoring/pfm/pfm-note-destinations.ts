import { Result } from "@praha/byethrow";
import { resolveNoteLink, type NoteLink } from "../note-links/note-destination";
import type { ComponentSpan } from "./pfm-components";
import { readPfmContent, type PfmRegion } from "./pfm-content-regions";
import type { PfmReferenceContext, SourceRange } from "./pfm-tree";

export type PfmNoteDestination = {
  form: "inline" | "reference" | "autolink" | "definition" | "note-embed" | "npc-stat-block";
  destination: string;
  destinationPath?: SourceRange;
  target: NoteLink;
  anchor?: string;
};

function componentDestination(
  { value, destinationPath }: ComponentSpan,
  context: PfmReferenceContext,
): PfmNoteDestination | undefined {
  if (value.kind === "note-embed") {
    const { destination, target } = value.embed;

    return {
      form: value.kind,
      destination,
      destinationPath,
      target: resolveNoteLink(context, destination),
      anchor: target.kind === "block" ? target.anchor : undefined,
    };
  }

  if (value.kind === "npc-stat-block") {
    return {
      form: value.kind,
      destination: value.destination,
      destinationPath,
      target: value.note,
    };
  }
}

function noteDestination(region: PfmRegion, context: PfmReferenceContext): PfmNoteDestination[] {
  switch (region.kind) {
    case "link":
      return [region];
    case "definition":
      return [{ ...region, form: "definition" }];
    case "component": {
      const destination = componentDestination(region.block, context);

      return destination ? [destination] : [];
    }

    default:
      return [];
  }
}

export function readPfmNoteDestinations(markdownLf: string, context: PfmReferenceContext) {
  return Result.pipe(
    readPfmContent(markdownLf, context),
    Result.map(({ regions }) =>
      [...regions.values()].flatMap((region) => noteDestination(region, context)),
    ),
  );
}
