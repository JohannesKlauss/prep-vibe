import { Result } from "@praha/byethrow";
import { invoke } from "@tauri-apps/api/core";
import { Option } from "byenull";
import * as v from "valibot";

import {
  type CampaignWorkspace,
  type RecoveryError,
  conflict,
  conflictChoice,
  conflictId,
  type WorkspaceError,
  lineEnding,
  notePath,
  revision,
  workspaceHandle,
} from "./campaign-workspace";

const catalog = v.nullable(
  v.strictObject({
    workspace: workspaceHandle,
    notes: v.array(v.strictObject({ path: notePath, title: v.pipe(v.string(), v.nonEmpty()) })),
  }),
);

const readRequest = v.strictObject({ workspace: workspaceHandle, path: notePath });

const conflictRequest = v.strictObject({
  workspace: workspaceHandle,
  conflictId,
  choice: conflictChoice,
});

const normalizedMarkdown = v.pipe(
  v.string(),
  v.check((markdown) => !markdown.includes("\r") && !/[\uD800-\uDFFF]/u.test(markdown)),
);

const utf16Offset = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(0xffffffff));

const rangeEdit = v.pipe(
  v.strictObject({
    fromUtf16: utf16Offset,
    toUtf16: utf16Offset,
    insertLf: normalizedMarkdown,
    lineEndings: v.array(lineEnding),
  }),
  v.check(
    ({ fromUtf16, toUtf16, insertLf, lineEndings }) =>
      fromUtf16 <= toUtf16 && insertLf.split("\n").length - 1 === lineEndings.length,
  ),
);

const editStep = v.strictObject({
  changes: v.pipe(
    v.array(rangeEdit),
    v.nonEmpty(),
    v.check((changes) =>
      changes.every(
        (change, index) => index === 0 || changes[index - 1].toUtf16 <= change.fromUtf16,
      ),
    ),
  ),
});

const draftRequest = v.strictObject({
  workspace: workspaceHandle,
  path: notePath,
  base: revision,
  steps: v.pipe(v.array(editStep), v.nonEmpty()),
});

const saveReceipt = v.strictObject({ revision });

const snapshot = v.pipe(
  v.strictObject({
    path: notePath,
    revision,
    markdownLf: normalizedMarkdown,
    lineEndings: v.array(lineEnding),
    recovery: v.optional(conflict),
  }),
  v.check(
    ({ path, markdownLf, lineEndings, recovery }) =>
      markdownLf.split("\n").length - 1 === lineEndings.length &&
      (!recovery || path === recovery.path),
  ),
);

const message = v.pipe(v.string(), v.nonEmpty());
const conflictError = v.strictObject({ kind: v.literal("conflict"), conflict });

const recoveryError = v.union([
  v.strictObject({
    kind: v.picklist(["invalid-request", "recovery-needed", "write-failed"]),
    message,
  }),
  conflictError,
]);

const workspaceError = v.union([
  recoveryError,
  v.strictObject({ kind: v.picklist(["folder-unavailable", "note-unavailable"]), message }),
]);

const replyEnvelope = v.variant("status", [
  v.strictObject({ status: v.literal("ok"), value: v.unknown() }),
  v.strictObject({ status: v.literal("error"), error: workspaceError }),
]);

type CommandArgs =
  | v.InferOutput<typeof readRequest>
  | v.InferOutput<typeof conflictRequest>
  | { draft: v.InferOutput<typeof draftRequest> };

type InvokeCommand = (command: string, args?: CommandArgs) => ReturnType<typeof invoke>;

const invalidReply: RecoveryError = {
  kind: "invalid-request",
  message: "Prep Vibe received an invalid response from its local workspace.",
};

export function createCampaignWorkspace(invokeCommand: InvokeCommand = invoke): CampaignWorkspace {
  async function call<T extends v.GenericSchema>(
    command: string,
    value: T,
    args?: CommandArgs,
  ): Promise<Result.Result<v.InferOutput<T>, WorkspaceError>> {
    try {
      const reply = v.safeParse(replyEnvelope, await invokeCommand(command, args));

      if (!reply.success) {
        return Result.fail(invalidReply);
      }

      if (reply.output.status === "error") {
        return Result.fail(reply.output.error);
      }

      const parsed = v.safeParse(value, reply.output.value);

      return parsed.success ? Result.succeed(parsed.output) : Result.fail(invalidReply);
    } catch {
      return Result.fail({
        kind: "recovery-needed",
        message: "Prep Vibe couldn’t reach its local workspace. Try again.",
      });
    }
  }

  async function recoveryCall<T extends v.GenericSchema>(
    command: string,
    value: T,
    args: CommandArgs,
  ) {
    const result = await call(command, value, args);

    if (Result.isFailure(result)) {
      const error = v.safeParse(recoveryError, result.error);

      return Result.fail(error.success ? error.output : invalidReply);
    }

    return result;
  }

  async function open(command: "open_last" | "choose_and_open") {
    const result = await call(command, catalog);

    if (Result.isFailure(result)) {
      return result;
    }

    return Result.succeed(result.value === null ? Option.none() : Option.some(result.value));
  }

  return {
    openLast: () => open("open_last"),
    chooseAndOpen: () => open("choose_and_open"),
    async saveDraft(input) {
      const parsed = v.safeParse(draftRequest, input);

      if (!parsed.success) {
        return Result.fail({
          kind: "invalid-request",
          message: "Prep Vibe couldn’t prepare this edit for saving.",
        });
      }

      const result = await call("save_draft", saveReceipt, { draft: parsed.output });

      if (
        Result.isFailure(result) &&
        result.error.kind === "conflict" &&
        result.error.conflict.path !== input.path
      ) {
        return Result.fail(invalidReply);
      }

      return result;
    },
    async recoverDraft(input) {
      const parsed = v.safeParse(draftRequest, input);

      if (!parsed.success) {
        return Result.fail(invalidReply);
      }

      const result = await recoveryCall("recover_draft", v.null(), { draft: parsed.output });

      return Result.isSuccess(result) ? Result.succeed(undefined) : result;
    },
    async applyConflictChoice(workspace, conflictId, choice) {
      const parsed = v.safeParse(conflictRequest, { workspace, conflictId, choice });

      return parsed.success
        ? recoveryCall("apply_conflict_choice", snapshot, parsed.output)
        : Result.fail(invalidReply);
    },
    async readNote(workspace, path) {
      const parsed = v.safeParse(readRequest, { workspace, path });

      if (!parsed.success) {
        return Result.fail({ kind: "invalid-request", message: "That note path is invalid." });
      }

      const result = await call("read_note", snapshot, parsed.output);

      if (Result.isSuccess(result) && result.value.path !== path) {
        return Result.fail(invalidReply);
      }

      return result;
    },
  };
}
