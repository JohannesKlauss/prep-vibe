import { Result } from "@praha/byethrow";
import {
  embedUnavailableMessages,
  loadEmbed,
  type ReadEmbedSource,
} from "../../authoring/embeds/embed-content";
import type { PfmDocument } from "../../authoring/pfm/pfm";
import type { PfmContent, PfmRegion } from "../../authoring/pfm/pfm-content-regions";
import type { Directive } from "../../authoring/pfm/pfm-tree";
import { parseImageDestination } from "../../campaign/images/image-destination";
import { noteTypeLabel } from "../../campaign/notes/note-properties";
import type { NoteImageRef } from "../../workspace/campaign-workspace";
import { resolveNpcBlock } from "../reader/reader-context";
import type { PacketNote, PacketPlan } from "./packet-plan";
import type { PacketReads, PacketRenderError, PacketSource, PacketWarning } from "./packet-types";

type PdfInset = {
  title: string;
  caption?: string;
  body: readonly string[] | PdfSource;
};

type PdfResource = { kind: "image"; url: string } | { kind: "inset"; value: PdfInset };

export type PdfMarkup = {
  kind: "markup";
  content: PfmContent;
  resources: ReadonlyMap<number, PdfResource>;
};

export type PdfSource = {
  document: PfmDocument;
  body: PdfMarkup | { kind: "literal"; text: string };
};

type PdfPlacement = {
  placement: PacketNote;
  standalone: boolean;
  startsPage: boolean;
};

export type PdfNote = PdfPlacement & {
  title: string;
  source: PdfSource;
};

type PacketAssets = {
  reads: PacketReads;
  signal: AbortSignal;
  warnings: PacketWarning[];
  images: Map<string, Promise<string | undefined>>;
};

async function decodeImage(bytes: ArrayBuffer, file: string) {
  const extension = file.slice(file.lastIndexOf(".") + 1);
  const jpeg = extension === "jpg";

  const url = URL.createObjectURL(
    new Blob([bytes], { type: jpeg ? "image/jpeg" : `image/${extension}` }),
  );

  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight));

    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));

    const paint = canvas.getContext("2d");
    paint?.drawImage(image, 0, 0, canvas.width, canvas.height);

    return paint ? canvas.toDataURL(jpeg ? "image/jpeg" : "image/png", 0.94) : undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadImage(ref: NoteImageRef, assets: PacketAssets) {
  try {
    const result = await assets.reads.readImage(ref);

    if (Result.isSuccess(result) && !assets.signal.aborted) {
      return await decodeImage(result.value, ref.file);
    }
  } catch {
    return;
  }
}

function readImage(ref: NoteImageRef, assets: PacketAssets) {
  const key = JSON.stringify([ref.note, ref.file]);
  const cached = assets.images.get(key);

  if (cached) return cached;

  const image = loadImage(ref, assets);
  assets.images.set(key, image);

  return image;
}

function warn(
  document: PfmDocument,
  assets: PacketAssets,
  kind: PacketWarning["kind"],
  message: string,
) {
  assets.warnings.push({ path: document.context.path, kind, message });
}

async function prepareInset(
  block: Extract<Directive, { kind: "note-embed" | "npc-stat-block" }>,
  document: PfmDocument,
  assets: PacketAssets,
  trail: readonly string[],
): Promise<PdfInset> {
  if (block.kind === "npc-stat-block") {
    const npc = await resolveNpcBlock(document.context, block.destination, async (path) =>
      Result.isSuccess(await assets.reads.readNote(path)),
    );

    if (npc.kind === "available") {
      return { title: block.label, body: [npc.heading, ...npc.sampleStats] };
    }

    warn(document, assets, "embed-unavailable", npc.message);

    return { title: block.label, body: [npc.message] };
  }

  const readEmbed: ReadEmbedSource = (path) =>
    Result.pipe(
      assets.reads.readNote(path),
      Result.map(({ document }) => ({
        document,
        context: document.context,
        markdown: document.markdownLf,
      })),
      Result.mapError(() => "read-failed"),
    );

  const embed = await loadEmbed(block.embed, document.context, trail, readEmbed);

  switch (embed.kind) {
    case "summary":
      return {
        title: embed.card.title,
        caption: noteTypeLabel(embed.card.noteType) ?? "General",
        body: [embed.card.text],
      };
    case "block":
      return {
        title: embed.title,
        caption: "Linked block",
        body: await prepareDocument(embed.document, assets, embed.trail),
      };
    case "unavailable": {
      const message = embedUnavailableMessages[embed.reason];
      warn(document, assets, "embed-unavailable", message);

      return { title: embed.title ?? "Linked note", body: [message] };
    }
  }
}

async function imageResource(
  document: PfmDocument,
  assets: PacketAssets,
  region: Extract<PfmRegion, { kind: "image" }>,
) {
  const reference = parseImageDestination(document.context.path, region.destination);
  const image = reference ? await readImage(reference, assets) : undefined;

  if (image) return image;

  warn(document, assets, "image-unavailable", region.alt || "An image could not be printed.");
}

async function readResource(
  region: PfmRegion,
  document: PfmDocument,
  assets: PacketAssets,
  trail: readonly string[],
): Promise<PdfResource | undefined> {
  if (region.kind === "image") {
    const url = await imageResource(document, assets, region);

    return url ? { kind: "image", url } : undefined;
  }

  if (region.kind === "component") {
    const value = await componentResource(region.block.value, document, assets, trail);

    return value ? { kind: "inset", value } : undefined;
  }
}

async function prepareMarkup(
  document: PfmDocument,
  content: PfmContent,
  assets: PacketAssets,
  trail: readonly string[],
): Promise<PdfMarkup> {
  const resources = new Map<number, PdfResource>();

  for (const [index, region] of content.regions) {
    if (assets.signal.aborted) break;

    const resource = await readResource(region, document, assets, trail);

    if (resource) resources.set(index, resource);
  }

  return { kind: "markup", content, resources };
}

function componentResource(
  block: Directive,
  document: PfmDocument,
  assets: PacketAssets,
  trail: readonly string[],
) {
  if (block.kind === "note-embed" || block.kind === "npc-stat-block") {
    return prepareInset(block, document, assets, trail);
  }
}

async function prepareDocument(
  document: PfmDocument,
  assets: PacketAssets,
  trail: readonly string[] = [],
): Promise<PdfSource> {
  const parsed = document.readContent();

  if (Result.isSuccess(parsed)) {
    return { document, body: await prepareMarkup(document, parsed.value, assets, trail) };
  }

  const reading = document.read();

  return {
    document,
    body: { kind: "literal", text: reading.kind === "literal" ? reading.text : "" },
  };
}

function* placements(roots: readonly PacketNote[], standalone = true): Generator<PdfPlacement> {
  for (const [index, placement] of roots.entries()) {
    yield { placement, standalone, startsPage: standalone && index !== 0 };
    yield* placements(placement.children, false);
  }
}

export async function preparePdfPacket(
  plan: PacketPlan,
  reads: PacketReads,
  signal: AbortSignal,
): Result.ResultAsync<{ notes: PdfNote[]; warnings: readonly PacketWarning[] }, PacketRenderError> {
  const notes: PdfNote[] = [];
  const assets: PacketAssets = { reads, signal, warnings: [], images: new Map() };

  for (const position of placements(plan.roots)) {
    if (signal.aborted) return Result.fail({ kind: "cancelled" });

    const read = await reads.readNote(position.placement.path);

    if (Result.isFailure(read)) return read;

    const { document, title }: PacketSource = read.value;
    const source = await prepareDocument(document, assets);
    notes.push({ ...position, title, source });
  }

  if (signal.aborted) return Result.fail({ kind: "cancelled" });

  return Result.succeed({ notes, warnings: assets.warnings });
}
