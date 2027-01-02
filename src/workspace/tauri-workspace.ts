import { Result } from "@praha/byethrow";
import { invoke } from "@tauri-apps/api/core";
import { Option } from "byenull";
import * as v from "valibot";
import {
  type CampaignWorkspace,
  type CampaignKey,
  type NoteImageStore,
  type NotePath,
  type RecoveryError,
  type RenameError,
  type RenameOperationId,
  notePath,
} from "./campaign-workspace";
import { tauriNoteImages } from "./tauri-note-images";
import { type PdfRename, type PdfTarget } from "./campaign-pdf-store";
import { tauriCampaignPdfs } from "./tauri-campaign-pdfs";
import * as protocol from "./workspace-protocol";

type CommandArgs =
  | { recent: CampaignKey }
  | v.InferOutput<typeof protocol.readRequest>
  | { request: v.InferOutput<typeof protocol.newNoteRequest> }
  | { request: v.InferOutput<typeof protocol.createRequest> }
  | { request: v.InferOutput<typeof protocol.deleteRequest> }
  | { request: v.InferOutput<typeof protocol.restoreRequest> }
  | { request: v.InferOutput<typeof protocol.renameRequest> }
  | { request: PdfRename }
  | { target: PdfTarget }
  | v.InferOutput<typeof protocol.referenceSourcesRequest>
  | { draft: v.InferOutput<typeof protocol.draftRequest> };

export type InvokeCommand = (
  command: string,
  args?: CommandArgs | ArrayBuffer | Parameters<NoteImageStore["readNoteImage"]>[0],
  options?: Parameters<typeof invoke>[2],
) => ReturnType<typeof invoke>;

const invalidReply = {
  kind: "invalid-request",
  message: "Prep Vibe received an invalid response from its local workspace.",
} satisfies RecoveryError;

const unreachable = {
  kind: "recovery-needed",
  message: "Prep Vibe couldn’t reach its local workspace. Try again.",
} satisfies RecoveryError;

function unconfirmedWrite(message: string) {
  return { kind: "recovery-needed", message } as const;
}

function unconfirmedDeletion(target: NotePath) {
  return {
    kind: "recovery-incomplete" as const,
    paths: [target],
    message: "Prep Vibe couldn’t confirm the Trash move. Check this note in Finder or Trash.",
  };
}

const replyEnvelope = v.variant("status", [
  v.strictObject({ status: v.literal("ok"), value: v.unknown() }),
  v.strictObject({ status: v.literal("error"), error: v.unknown() }),
]);

type ParseIssues = Result.InferFailure<ReturnType<typeof Result.parse>>;

async function sendRequest<Request, Value, Failure>(
  parsed: Result.Result<Request, ParseIssues>,
  send: (request: Request) => Result.ResultAsync<Value, Failure>,
  invalidMessage = invalidReply.message,
) {
  return Result.pipe(
    parsed,
    Result.mapError(() => ({ kind: "invalid-request" as const, message: invalidMessage })),
    Result.andThen(send),
  );
}

function nativeCommand(invokeCommand: InvokeCommand) {
  return async function call<T extends v.GenericSchema, E extends v.GenericSchema, F = never>(
    command: string,
    value: T,
    error: E,
    args?: CommandArgs,
    unconfirmed?: F,
  ): Result.ResultAsync<v.InferOutput<T>, v.InferOutput<E> | RecoveryError | F> {
    const invalid = unconfirmed ?? invalidReply;

    try {
      return Result.pipe(
        Result.parse(replyEnvelope, await invokeCommand(command, args)),
        Result.mapError(() => invalid),
        Result.andThen((reply) => {
          if (reply.status === "error") {
            const failure = v.safeParse(error, reply.error);

            return Result.fail(failure.success ? failure.output : invalid);
          }

          return Result.pipe(
            Result.parse(value, reply.value),
            Result.mapError(() => invalid),
          );
        }),
      );
    } catch {
      return Result.fail(unconfirmed ?? unreachable);
    }
  };
}

function draftCommands(
  call: ReturnType<typeof nativeCommand>,
): Pick<CampaignWorkspace, "saveDraft" | "recoverDraft" | "openDraft"> {
  return {
    saveDraft: (input) =>
      sendRequest(
        Result.parse(protocol.draftRequest, input),
        (draft) =>
          call(
            "save_draft",
            protocol.saveReceipt,
            protocol.saveError(draft.path),
            { draft },
            unconfirmedWrite(
              `Prep Vibe couldn’t confirm the save to “${draft.path}”. Your edits are still open.`,
            ),
          ),
        "Prep Vibe couldn’t prepare this edit for saving.",
      ),
    recoverDraft: (input) =>
      Result.pipe(
        sendRequest(Result.parse(protocol.draftRequest, input), (draft) =>
          call(
            "recover_draft",
            v.null(),
            protocol.recoveryError,
            { draft },
            unconfirmedWrite(`Prep Vibe couldn’t confirm the recovery copy of “${draft.path}”.`),
          ),
        ),
        Result.map(() => undefined),
      ),
    openDraft: (workspace, path) =>
      sendRequest(Result.parse(protocol.readRequest, { workspace, path }), (request) =>
        call("open_draft", protocol.draftOpenFor(request.path), protocol.workspaceError, request),
      ),
  };
}

function deletionCommands(
  call: ReturnType<typeof nativeCommand>,
): Pick<CampaignWorkspace, "deletionCatalog" | "deleteNote" | "restoreNote"> {
  return {
    deletionCatalog: (workspace, path) =>
      sendRequest(Result.parse(protocol.readRequest, { workspace, path }), (request) =>
        call("deletion_catalog", v.array(notePath), protocol.deleteError, request),
      ),
    deleteNote: (input) =>
      sendRequest(Result.parse(protocol.deleteRequest, input), (request) =>
        call(
          "delete_note",
          protocol.deletionReceiptFor(request.target),
          protocol.deleteError,
          { request },
          unconfirmedDeletion(request.target),
        ),
      ),
    restoreNote: (input) =>
      sendRequest(Result.parse(protocol.restoreRequest, input), (request) =>
        call(
          "restore_note",
          protocol.restoreReceipt,
          protocol.deleteError,
          { request },
          unconfirmedWrite(
            "Prep Vibe couldn’t confirm the restoration. Check the note in Finder or Trash.",
          ),
        ),
      ),
  };
}

function unconfirmedRename(operationId: RenameOperationId): RenameError {
  return {
    kind: "resume-required",
    operationId,
    message: "Prep Vibe couldn’t confirm the rename. Try again to finish it.",
  };
}

function renameCommands(
  call: ReturnType<typeof nativeCommand>,
): Pick<CampaignWorkspace, "listReferenceSources" | "renameNote"> {
  return {
    listReferenceSources: (workspace) =>
      sendRequest(Result.parse(protocol.referenceSourcesRequest, { workspace }), (request) =>
        call("list_reference_sources", protocol.referenceSources, protocol.workspaceError, request),
      ),
    renameNote: (input) =>
      Result.pipe(
        Result.parse(protocol.renameRequest, input),
        Result.mapError((): RenameError => ({ kind: "rejected", cause: invalidReply })),
        Result.andThen((request) => {
          const unconfirmed = unconfirmedRename(request.operationId);

          return Result.pipe(
            call(
              "rename_note",
              protocol.renameReceiptFor(request),
              protocol.renameErrorFor(request),
              { request },
              unconfirmed,
            ),
            Result.mapError((error) =>
              error.kind === "rejected" || error.kind === "resume-required" ? error : unconfirmed,
            ),
          );
        }),
      ),
  };
}

export function createCampaignWorkspace(invokeCommand: InvokeCommand = invoke): CampaignWorkspace {
  const call = nativeCommand(invokeCommand);

  function open(command: "open_last" | "choose_and_open", recent?: CampaignKey) {
    return Result.pipe(
      call(command, protocol.catalog, protocol.workspaceError, recent ? { recent } : undefined),
      Result.map((catalog) => Option.some(catalog)),
    );
  }

  return {
    openLast: () => open("open_last"),
    chooseAndOpen: (recent) => open("choose_and_open", recent),
    ...tauriNoteImages(invokeCommand),
    ...tauriCampaignPdfs(invokeCommand),
    ...deletionCommands(call),
    ...renameCommands(call),
    createNote: (input) =>
      sendRequest(Result.parse(protocol.newNoteRequest, input), (request) =>
        call(
          "create_note",
          protocol.snapshotFor(request.target),
          protocol.creationError(request.target),
          { request },
          unconfirmedWrite(
            `Prep Vibe couldn’t confirm creation of “${request.target}”. Check the campaign folder before trying again.`,
          ),
        ),
      ),
    createAndLink: (input) =>
      sendRequest(Result.parse(protocol.createRequest, input), (request) =>
        call(
          "create_and_link",
          protocol.creationReceiptFor(request.plan.target),
          protocol.creationError(request.plan.target, request.draft.path),
          { request },
          unconfirmedWrite(
            `Prep Vibe couldn’t confirm the link from “${request.draft.path}” to “${request.plan.target}”. Check both notes before trying again.`,
          ),
        ),
      ),
    ...draftCommands(call),
    readNote: (workspace, path) =>
      sendRequest(
        Result.parse(protocol.readRequest, { workspace, path }),
        (request) =>
          call("read_note", protocol.snapshotFor(request.path), protocol.workspaceError, request),
        "That note path is invalid.",
      ),
  };
}
