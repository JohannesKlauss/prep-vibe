import { Result } from "@praha/byethrow";
import { parseImageDestination } from "../../campaign/images/image-destination";
import type { NoteImageRef } from "../../workspace/campaign-workspace";
import { resolveNoteLink, type NoteLink } from "../note-links/note-destination";
import type { ComponentSpan } from "./pfm-components";
import { readPfmContent, type PfmRegion } from "./pfm-content-regions";
import type { PfmReferenceContext, SourceRange } from "./pfm-tree";

type ImageTarget = { kind: "note-image"; image: NoteImageRef };

export type PfmDestination = {
  form:
    | "inline"
    | "reference"
    | "autolink"
    | "definition"
    | "note-embed"
    | "npc-stat-block"
    | "image-inline"
    | "image-reference";
  destination: string;
  destinationPath?: SourceRange;
  target: NoteLink | ImageTarget;
  anchor?: string;
};

function componentDestination(
  { value, destinationPath }: ComponentSpan,
  context: PfmReferenceContext,
): PfmDestination | undefined {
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

function imageTarget(context: PfmReferenceContext, destination: string): ImageTarget | undefined {
  const image = parseImageDestination(context.path, destination);

  if (image) return { kind: "note-image", image };
}

function readDestination(region: PfmRegion, context: PfmReferenceContext): PfmDestination[] {
  switch (region.kind) {
    case "link":
      return [{ ...region, target: imageTarget(context, region.destination) ?? region.target }];
    case "definition":
      return [
        {
          ...region,
          form: "definition",
          target: imageTarget(context, region.destination) ?? region.target,
        },
      ];
    case "image":
      return [
        {
          ...region,
          target: imageTarget(context, region.destination) ?? {
            kind: "inert",
            destination: region.destination,
          },
        },
      ];
    case "component": {
      const destination = componentDestination(region.block, context);

      return destination ? [destination] : [];
    }

    default:
      return [];
  }
}

export function readPfmDestinations(markdownLf: string, context: PfmReferenceContext) {
  return Result.pipe(
    readPfmContent(markdownLf, context),
    Result.map(({ regions }) =>
      [...regions.values()].flatMap((region) => readDestination(region, context)),
    ),
  );
}
