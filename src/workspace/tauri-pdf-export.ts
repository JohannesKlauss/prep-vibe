import { Result } from "@praha/byethrow";
import { invoke } from "@tauri-apps/api/core";
import * as v from "valibot";
import { MAX_PDF_BYTES, pdfFilename } from "./campaign-pdf-store";
import type { InvokeCommand } from "./tauri-workspace";

const receipt = v.variant("kind", [
  v.strictObject({
    kind: v.literal("saved"),
    path: v.pipe(v.string(), v.startsWith("/"), v.excludes("\0")),
  }),
  v.strictObject({ kind: v.literal("cancelled") }),
]);

export function revealExportPdf(path: string): Promise<void> {
  return invoke("reveal_export_pdf", { path });
}

const failure = v.strictObject({
  kind: v.picklist([
    "invalid-request",
    "invalid-pdf",
    "too-large",
    "campaign-destination",
    "write-failed",
    "unconfirmed",
  ]),
  message: v.pipe(v.string(), v.nonEmpty()),
});

type ExportPdfSaveError = v.InferOutput<typeof failure>;

const unconfirmed = {
  kind: "unconfirmed",
  message: "Prep Vibe couldn’t confirm the PDF save.",
} satisfies ExportPdfSaveError;

export async function saveExportPdf(
  { suggestedFilename, pdf }: Readonly<{ suggestedFilename: string; pdf: Blob }>,
  send: InvokeCommand = invoke,
): Result.ResultAsync<v.InferOutput<typeof receipt>, ExportPdfSaveError> {
  const name = v.safeParse(pdfFilename, suggestedFilename);

  if (!name.success) {
    return Result.fail({
      kind: "invalid-request",
      message: "Choose a visible PDF filename.",
    });
  }

  if (pdf.size > MAX_PDF_BYTES) {
    return Result.fail({
      kind: "too-large",
      message: "That PDF is larger than 128 MiB.",
    });
  }

  let bytes: ArrayBuffer;

  try {
    bytes = await pdf.arrayBuffer();
  } catch {
    return Result.fail({
      kind: "invalid-pdf",
      message: "Prep Vibe couldn’t read the PDF to save it.",
    });
  }

  try {
    const response = await send("save_export_pdf", bytes, {
      headers: { "x-pdf-name": encodeURIComponent(name.output) },
    });

    const parsed = v.safeParse(receipt, response);

    return parsed.success ? Result.succeed(parsed.output) : Result.fail(unconfirmed);
  } catch (reason) {
    const parsed = v.safeParse(failure, reason);

    return Result.fail(parsed.success ? parsed.output : unconfirmed);
  }
}
