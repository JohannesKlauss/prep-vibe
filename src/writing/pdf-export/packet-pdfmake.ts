import { Result } from "@praha/byethrow";
import type { Content, TableCell, TDocumentDefinitions } from "pdfmake/interfaces";
import * as v from "valibot";
import type { NotePath } from "../../workspace/campaign-workspace";
import { MAX_PDF_BYTES, pdfFilename } from "../../workspace/campaign-pdf-store";
import { readPdfPageMap } from "../pdf-viewer/pdf-document";
import type { PacketPlan } from "./packet-plan";
import type { PacketArtifact, PacketReads, PacketRenderError } from "./packet-types";
import { printPdfSource } from "./pdf-blocks";
import type { PdfTitleDestination } from "./pdf-inline";
import { pdfmake, registerCjkFont } from "./pdf-fonts";
import { preparePdfPacket, type PdfNote } from "./pdf-sources";
import { bodyStyle, heading, muted, packetMargin, packetWidth, pdfText, rule } from "./pdf-style";

const headingSizes = [24, 19, 16, 14, 12, 11] as const;
const pageMapPasses = 5;
const headerCaptionLimit = 72;
const scalarContent = v.union([v.string(), v.number(), v.undefined()]);
const cjkFontStyle = v.looseObject({ font: v.literal("CJK") });

type ContentBranch = Content | TableCell | ContentBranch[] | undefined;

function suggestedFilename(title: string) {
  const name = title
    .replace(/[/\\:\p{Cc}\p{Cs}]/gu, "-")
    .replace(/^[.\s]+/u, "")
    .replace(/\.pdf$/iu, "")
    .trim();

  const filename = `${Array.from(name).slice(0, 60).join("")}.pdf`;

  return v.is(pdfFilename, filename) ? filename : "Notes.pdf";
}

function usesCjkFont(content: ContentBranch): boolean {
  if (Array.isArray(content)) return content.some(usesCjkFont);

  if (v.is(scalarContent, content)) return false;

  return (
    v.is(cjkFontStyle, content) ||
    [
      content.text,
      content.stack,
      content.columns,
      content.ul,
      content.ol,
      content.section,
      content.table?.body,
    ].some(usesCjkFont)
  );
}

function printNote(
  note: PdfNote,
  destinations: ReadonlyMap<NotePath, PdfTitleDestination>,
): Content[] {
  const body = printPdfSource(note.source, { width: packetWidth, destinations });

  return [
    {
      ...heading(pdfText(note.title), headingSizes[note.placement.level - 1]),
      id: destinations.get(note.placement.path)?.id,
      pageBreak: note.startsPage ? "before" : undefined,
      headlineLevel: body.length > 0 ? note.placement.level : undefined,
    },
    ...body,
  ];
}

function documentDefinition(
  title: string,
  notes: readonly PdfNote[],
  destinations: ReadonlyMap<NotePath, PdfTitleDestination>,
) {
  const content = notes.flatMap((note) => printNote(note, destinations));
  const caption = title.replace(/\s+/gu, " ");
  const printTitle = Array.from(caption).slice(0, headerCaptionLimit).join("");
  const abbreviated = printTitle !== caption;

  if (abbreviated) content.unshift(heading(pdfText(title), 20));

  return {
    pageSize: "A4",
    pageMargins: [packetMargin, 62, packetMargin, 48],
    info: { title },
    header: {
      stack: [
        {
          text: pdfText(abbreviated ? `${printTitle}…` : caption),
          font: "Roboto",
          fontSize: 10,
          bold: true,
          lineHeight: 1,
          wordBreak: "break-all",
        },
        rule(packetWidth),
      ],
      margin: [packetMargin, 19, packetMargin, 0],
    },
    footer: (page) => ({
      text: String(page),
      font: "Roboto",
      fontSize: 9,
      color: muted,
      alignment: "center",
      margin: [0, 13, 0, 0],
    }),
    defaultStyle: bodyStyle,
    pageBreakBefore(current, rest) {
      return (
        current.headlineLevel !== undefined &&
        rest.getFollowingNodesOnPage().length === 0 &&
        rest.getPreviousNodesOnPage().length > 0
      );
    },
    content,
  } satisfies TDocumentDefinitions;
}

type PageMap = NonNullable<Awaited<ReturnType<typeof readPdfPageMap>>>;

function unresolvedReferences(): PacketRenderError {
  return {
    kind: "reference-failed",
    message: "Prep Vibe couldn’t verify the packet’s page references.",
  };
}

async function renderPass(
  definition: TDocumentDefinitions,
  ids: readonly string[],
  signal: AbortSignal,
): Result.ResultAsync<{ bytes: Uint8Array<ArrayBuffer>; pages: PageMap }, PacketRenderError> {
  if (signal.aborted) return Result.fail({ kind: "cancelled" });

  const buffer = await pdfmake.createPdf(definition).getBuffer();

  if (signal.aborted) return Result.fail({ kind: "cancelled" });

  if (buffer.length > MAX_PDF_BYTES) {
    return Result.fail({
      kind: "layout-failed",
      message: "This packet is too large to save as one PDF.",
    });
  }

  const bytes = Uint8Array.from(buffer);
  const pages = await readPdfPageMap(bytes.slice().buffer, ids, signal);

  if (signal.aborted) return Result.fail({ kind: "cancelled" });

  if (!pages) return Result.fail(unresolvedReferences());

  return Result.succeed({ bytes, pages });
}

function finishPacket(bytes: Uint8Array<ArrayBuffer>, pages: PageMap) {
  if (pages.hasMissingGlyphs) {
    return Result.fail({
      kind: "layout-failed" as const,
      message: "The PDF fonts couldn’t print some characters in this packet.",
    });
  }

  return Result.succeed(new Blob([bytes], { type: "application/pdf" }));
}

function updateDestinations(
  rendered: PageMap,
  destinations: ReadonlyMap<NotePath, { id: string; page: number }>,
) {
  let changed = false;

  for (const destination of destinations.values()) {
    const page = rendered.destinations.get(destination.id);

    if (page === undefined || destination.page === page) continue;

    destination.page = page;
    changed = true;
  }

  return changed;
}

async function paginate(
  title: string,
  notes: readonly PdfNote[],
  signal: AbortSignal,
): Result.ResultAsync<Blob, PacketRenderError> {
  const destinations = new Map(
    notes.map(({ placement }, index) => [placement.path, { id: `note-${index + 1}`, page: 1 }]),
  );

  const ids = Array.from(destinations.values(), ({ id }) => id);

  for (let pass = 0; pass < pageMapPasses; pass++) {
    const definition = documentDefinition(title, notes, destinations);

    if (pass === 0 && usesCjkFont([definition.header, definition.content])) {
      await registerCjkFont();
    }

    const result = await renderPass(definition, ids, signal);

    if (Result.isFailure(result)) return result;

    const { bytes, pages } = result.value;

    if (!updateDestinations(pages, destinations)) {
      return finishPacket(bytes, pages);
    }
  }

  return Result.fail(unresolvedReferences());
}

export async function renderPacket(
  plan: PacketPlan,
  reads: PacketReads,
  signal: AbortSignal,
): Result.ResultAsync<PacketArtifact, PacketRenderError> {
  const title = plan.title.trim();

  if (plan.workspace !== reads.workspace) {
    return Result.fail({
      kind: "layout-failed",
      message: "This packet belongs to another campaign.",
    });
  }

  if (!title) return Result.fail({ kind: "missing-title" });

  if (plan.roots.length === 0) return Result.fail({ kind: "empty-packet" });

  try {
    return await Result.pipe(
      preparePdfPacket(plan, reads, signal),
      Result.andThen(({ notes, warnings }) =>
        Result.pipe(
          paginate(title, notes, signal),
          Result.map((pdf) => ({
            pdf,
            suggestedFilename: suggestedFilename(title),
            warnings,
          })),
        ),
      ),
    );
  } catch {
    return signal.aborted
      ? Result.fail({ kind: "cancelled" })
      : Result.fail({
          kind: "layout-failed",
          message: "Prep Vibe couldn’t render this PDF packet.",
        });
  }
}
