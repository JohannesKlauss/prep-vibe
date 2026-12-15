import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { type WorkspaceHandle, workspaceHandle } from "./campaign-workspace";

export const MAX_PDF_BYTES = 128 * 1024 * 1024;

const extension = /\.pdf$/i;
const invalidNameCharacter = /[/\\:\p{Cc}\uD800-\uDFFF]/u;

export const pdfFilename = v.pipe(
  v.string(),
  v.check(
    (name) =>
      extension.test(name) &&
      name.slice(0, -4).trim().length > 0 &&
      !name.startsWith(".") &&
      !invalidNameCharacter.test(name),
  ),
  v.brand("PdfFilename"),
);

export function pdfTitle(name: PdfFilename) {
  return name.slice(0, -4);
}

const renameTitle = v.pipe(
  v.string(),
  v.check((raw) => !invalidNameCharacter.test(raw)),
  v.trim(),
);

export function parsePdfRename(raw: string, from: PdfFilename) {
  return Result.pipe(
    Result.parse(renameTitle, raw),
    Result.andThen((title) =>
      title === pdfTitle(from)
        ? Result.succeed(from)
        : Result.parse(pdfFilename, `${title.replace(extension, "").trim()}${from.slice(-4)}`),
    ),
    Result.mapError(() => ({
      kind: "invalid-request" as const,
      message: "Enter a visible PDF name without slashes, colons, or control characters.",
    })),
  );
}

export const pdfEntry = v.strictObject({ name: pdfFilename });

export const pdfCatalog = v.pipe(
  v.array(pdfEntry),
  v.check((entries) => new Set(entries.map(({ name }) => name)).size === entries.length),
);

export const pdfTarget = v.strictObject({ workspace: workspaceHandle, name: pdfFilename });
export const pdfBytes = v.instance(ArrayBuffer);
export const pdfImport = v.strictObject({ ...pdfTarget.entries, bytes: pdfBytes });
const pdfMove = v.strictObject({ from: pdfFilename, to: pdfFilename });
export const pdfRename = v.strictObject({ workspace: workspaceHandle, move: pdfMove });

export const pdfImported = v.strictObject({ kind: v.literal("imported"), ...pdfTarget.entries });
export const pdfRenamed = v.strictObject({ kind: v.literal("renamed"), ...pdfRename.entries });
export const pdfDeleted = v.strictObject({ kind: v.literal("deleted"), ...pdfTarget.entries });

const message = v.pipe(v.string(), v.nonEmpty());

export const pdfError = v.union([
  v.strictObject({ kind: v.literal("name-taken"), name: pdfFilename, message }),
  v.strictObject({
    kind: v.picklist([
      "invalid-request",
      "stale-workspace",
      "pdf-unavailable",
      "invalid-pdf",
      "too-large",
      "read-failed",
      "write-failed",
    ]),
    message,
  }),
]);

export const pdfMutationError = v.union([
  pdfError,
  v.strictObject({ kind: v.literal("unconfirmed"), message }),
]);

export type PdfFilename = v.InferOutput<typeof pdfFilename>;

export type PdfEntry = Readonly<v.InferOutput<typeof pdfEntry>>;

export type PdfTarget = Readonly<v.InferOutput<typeof pdfTarget>>;

export type PdfMove = Readonly<v.InferOutput<typeof pdfMove>>;

export type PdfRename = Readonly<v.InferOutput<typeof pdfRename>>;

export type PdfImport = Readonly<v.InferOutput<typeof pdfImport>>;

export type PdfChange = Readonly<
  | v.InferOutput<typeof pdfImported>
  | v.InferOutput<typeof pdfRenamed>
  | v.InferOutput<typeof pdfDeleted>
>;

export type PdfError = v.InferOutput<typeof pdfError>;

export type PdfMutationError = v.InferOutput<typeof pdfMutationError>;

type MutationResult<K extends PdfChange["kind"]> = Result.ResultAsync<
  Extract<PdfChange, { kind: K }>,
  PdfMutationError
>;

export interface CampaignPdfStore {
  listPdfs(workspace: WorkspaceHandle): Result.ResultAsync<readonly PdfEntry[], PdfError>;
  importPdf(input: PdfImport): MutationResult<"imported">;
  readPdf(target: PdfTarget): Result.ResultAsync<ArrayBuffer, PdfError>;
  renamePdf(input: PdfRename): MutationResult<"renamed">;
  deletePdf(target: PdfTarget): MutationResult<"deleted">;
}
