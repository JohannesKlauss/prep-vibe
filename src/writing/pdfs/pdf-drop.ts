import { Result } from "@praha/byethrow";
import { MAX_PDF_BYTES, pdfFilename, type PdfFilename } from "../../workspace/campaign-pdf-store";
import { inspectPdf } from "../pdf-viewer/pdf-document";

export function pdfCandidate(file: File) {
  return /\.pdf$/i.test(file.name) || file.type === "application/pdf";
}

const preflightErrors = {
  "password-required": "Choose an unlocked PDF.",
  unreadable: "Prep Vibe couldn’t open this PDF.",
};

export async function planPdfDrop(
  file: File,
  canContinue: () => boolean,
): Result.ResultAsync<{ name: PdfFilename; bytes: ArrayBuffer }, string | undefined> {
  if (!pdfCandidate(file)) return Result.fail("This is not a PDF.");

  if (file.size > MAX_PDF_BYTES) return Result.fail("This PDF exceeds the file size limit.");

  const name = Result.parse(pdfFilename, file.name);

  if (Result.isFailure(name)) return Result.fail("This is not a valid PDF filename.");

  const contents = await Result.try({
    try: () => file.arrayBuffer(),
    catch: () => "Prep Vibe couldn’t read the file.",
  });

  if (Result.isFailure(contents)) return contents;

  if (!canContinue()) return Result.fail(undefined);

  const bytes = contents.value;
  const inspected = await inspectPdf(bytes.slice(0));

  if (inspected !== "valid") return Result.fail(preflightErrors[inspected]);

  return canContinue() ? Result.succeed({ name: name.value, bytes }) : Result.fail(undefined);
}

export function routePdfDragOver(event: DragEvent) {
  const transfer = event.dataTransfer;

  if (!transfer?.types.includes("Files")) return;

  const items = [...transfer.items].filter((item) => item.kind === "file");

  const knownNonPdf =
    items.length > 0 &&
    items.every(
      ({ type }) => type && type !== "application/pdf" && type !== "application/octet-stream",
    );

  if (knownNonPdf) return;

  event.preventDefault();
  event.stopPropagation();
  transfer.dropEffect = "copy";
}

export function claimPdfDrop(event: DragEvent) {
  const files = Array.from(event.dataTransfer?.files ?? []);

  if (!files.some(pdfCandidate)) return;

  event.preventDefault();
  event.stopPropagation();

  return files;
}
