import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { workspaceHandle } from "./campaign-workspace";
import {
  type CampaignPdfStore,
  type PdfFilename,
  MAX_PDF_BYTES,
  pdfBytes,
  pdfCatalog,
  pdfDeleted,
  pdfError,
  pdfImport,
  pdfImported,
  pdfMutationError,
  pdfRename,
  pdfRenamed,
  pdfTarget,
} from "./campaign-pdf-store";
import type { InvokeCommand } from "./tauri-workspace";

const invalidRequest = {
  kind: "invalid-request",
  message: "Prep Vibe couldn’t identify that PDF.",
} as const;

const readFailed = {
  kind: "read-failed",
  message: "Prep Vibe couldn’t read that PDF.",
} as const;

const unconfirmed = {
  kind: "unconfirmed",
  message: "Prep Vibe couldn’t confirm the PDF change.",
} as const;

const tooLarge = {
  kind: "too-large",
  message: `Choose a PDF no larger than ${MAX_PDF_BYTES / (1024 * 1024)} MiB.`,
} as const;

function sameSpelling(left: PdfFilename, right: PdfFilename) {
  return left.normalize() === right.normalize();
}

function pdfCommands(invoke: InvokeCommand) {
  return async function call<
    Value extends v.GenericSchema,
    Failure extends v.GenericSchema,
    Fallback,
  >(
    command: string,
    value: Value,
    failure: Failure,
    fallback: Fallback,
    args: Parameters<InvokeCommand>[1],
    options?: Parameters<InvokeCommand>[2],
  ): Result.ResultAsync<v.InferOutput<Value>, v.InferOutput<Failure> | Fallback> {
    try {
      const response = options ? await invoke(command, args, options) : await invoke(command, args);
      const parsed = v.safeParse(value, response);

      return parsed.success ? Result.succeed(parsed.output) : Result.fail(fallback);
    } catch (reason) {
      const parsed = v.safeParse(failure, reason);

      return Result.fail(parsed.success ? parsed.output : fallback);
    }
  };
}

export function tauriCampaignPdfs(invoke: InvokeCommand): CampaignPdfStore {
  const call = pdfCommands(invoke);

  async function mutate<Input extends v.GenericSchema, Receipt extends v.GenericSchema>(
    input: v.InferInput<Input>,
    contract: {
      command: string;
      request: Input;
      receipt: Receipt;
      args: (request: v.InferOutput<Input>) => Parameters<InvokeCommand>[1];
      matches: (request: v.InferOutput<Input>, receipt: v.InferOutput<Receipt>) => boolean;
    },
  ) {
    const request = v.safeParse(contract.request, input);

    if (!request.success) return Result.fail(invalidRequest);

    const value = v.pipe(
      contract.receipt,
      v.check((reply) => contract.matches(request.output, reply)),
    );

    return call(
      contract.command,
      value,
      pdfMutationError,
      unconfirmed,
      contract.args(request.output),
    );
  }

  return {
    async listPdfs(input) {
      const workspace = v.safeParse(workspaceHandle, input);

      if (!workspace.success) return Result.fail(invalidRequest);

      return call("list_pdfs", pdfCatalog, pdfError, readFailed, { workspace: workspace.output });
    },
    async importPdf(input) {
      const request = v.safeParse(pdfImport, input);

      if (!request.success) return Result.fail(invalidRequest);

      const { workspace, name, bytes } = request.output;

      if (bytes.byteLength > MAX_PDF_BYTES) return Result.fail(tooLarge);

      return call(
        "import_pdf",
        v.pipe(
          pdfImported,
          v.check((reply) => reply.workspace === workspace && sameSpelling(reply.name, name)),
        ),
        pdfMutationError,
        unconfirmed,
        bytes,
        { headers: { "x-workspace": workspace, "x-pdf-name": encodeURIComponent(name) } },
      );
    },
    async readPdf(input) {
      const request = v.safeParse(pdfTarget, input);

      if (!request.success) return Result.fail(invalidRequest);

      return call(
        "read_pdf",
        v.pipe(
          pdfBytes,
          v.check((bytes) => bytes.byteLength <= MAX_PDF_BYTES),
        ),
        pdfError,
        readFailed,
        { target: request.output },
      );
    },
    renamePdf: (input) =>
      mutate(input, {
        command: "rename_pdf",
        request: pdfRename,
        receipt: pdfRenamed,
        args: (request) => ({ request }),
        matches: ({ workspace, move }, reply) =>
          reply.workspace === workspace &&
          reply.move.from === move.from &&
          sameSpelling(reply.move.to, move.to),
      }),
    deletePdf: (input) =>
      mutate(input, {
        command: "delete_pdf",
        request: pdfTarget,
        receipt: pdfDeleted,
        args: (target) => ({ target }),
        matches: ({ workspace, name }, reply) =>
          reply.workspace === workspace && reply.name === name,
      }),
  };
}
