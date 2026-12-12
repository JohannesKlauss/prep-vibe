import { reader_text, SourceTextSource } from "@mdsvex/parse";
import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { NotePath } from "../../workspace/campaign-workspace";
import type { ComponentSpan } from "./pfm-components";
import type { PfmRegions } from "./pfm-content-regions";
import { resolveNoteLink, type NoteLink } from "../note-links/note-destination";
import { markdownDestinationPath } from "./pfm-destination-path";
import { range, type Directive, type PfmReferenceContext, type SourceRange } from "./pfm-tree";

export type PfmLink = {
  kind: "link";
  form: "inline" | "reference" | "autolink";
  range: SourceRange;
  label?: SourceRange;
  destination: string;
  destinationPath?: SourceRange;
  target: NoteLink;
};

export type PfmImage = {
  kind: "image";
  form: "image-inline" | "image-reference";
  range: SourceRange;
  alt: string;
  destination: string;
  destinationPath?: SourceRange;
};

export type PfmDefinition = {
  kind: "definition";
  range: SourceRange;
  identifier: string;
  destination: string;
  destinationPath?: SourceRange;
  target: NoteLink;
};

export type PfmEmbed = { node: number; span: ComponentSpan };

function linkLabel(cursor: Cursor) {
  const { start, end, source, value_start: from, value_end: to } = cursor;

  if (from !== start + 1 || to < from) return;

  const suffix = source.slice(to, end);

  if (suffix.startsWith("](")) return { form: "inline" as const, label: range(from, to) };

  if (suffix.startsWith("][")) return { form: "reference" as const, label: range(from, to) };
}

export function readPfmLink(cursor: Cursor, context: PfmReferenceContext): PfmLink | undefined {
  const destination = cursor.meta()?.href;

  if (!v.is(v.string(), destination)) return;

  const label = linkLabel(cursor);

  return {
    ...(label ?? { form: "autolink" }),
    kind: "link",
    range: range(cursor.start, cursor.end),
    destination,
    destinationPath:
      label?.form === "inline"
        ? markdownDestinationPath(cursor, cursor.value_end + 2, destination)
        : undefined,
    target: resolveNoteLink(context, destination),
  };
}

export function readPfmImage(cursor: Cursor): PfmImage | undefined {
  const destination = cursor.meta()?.src;

  if (v.is(v.string(), destination)) {
    const { start, end, value_end: labelEnd, source } = cursor;
    const inline = source.startsWith("](", labelEnd);

    return {
      kind: "image",
      form: inline ? "image-inline" : "image-reference",
      range: range(start, end),
      alt: reader_text(cursor.buffer, new SourceTextSource(source), cursor.index, undefined),
      destination,
      destinationPath: inline
        ? markdownDestinationPath(cursor, labelEnd + 2, destination)
        : undefined,
    };
  }
}

const definitionMeta = v.object({ label: v.string(), href: v.string() });

export function readPfmDefinition(
  cursor: Cursor,
  context: PfmReferenceContext,
): PfmDefinition | undefined {
  const parsed = v.safeParse(definitionMeta, cursor.meta());

  if (parsed.success) {
    return {
      kind: "definition",
      range: range(cursor.start, cursor.end),
      identifier: parsed.output.label,
      destination: parsed.output.href,
      destinationPath: markdownDestinationPath(cursor, cursor.value_end + 2, parsed.output.href),
      target: resolveNoteLink(context, parsed.output.href),
    };
  }
}

function noteTarget(value: Directive, context: PfmReferenceContext) {
  switch (value.kind) {
    case "note-embed":
      return resolveNoteLink(context, value.embed.destination);
    case "npc-stat-block":
      return value.note;
  }
}

function reaches(link: NoteLink | undefined, target: NotePath) {
  return link?.kind === "campaign-note" && link.path === target;
}

export function pfmReferencesTo(
  regions: PfmRegions,
  context: PfmReferenceContext,
  target: NotePath,
) {
  const links: PfmLink[] = [];
  const definitions: PfmDefinition[] = [];
  const embeds: PfmEmbed[] = [];

  for (const [node, region] of regions) {
    switch (region.kind) {
      case "link":
        if (reaches(region.target, target)) links.push(region);
        break;
      case "definition":
        if (reaches(region.target, target)) definitions.push(region);
        break;
      case "component":
        if (reaches(noteTarget(region.block.value, context), target))
          embeds.push({ node, span: region.block });
        break;
    }
  }

  return { links, definitions, embeds };
}
