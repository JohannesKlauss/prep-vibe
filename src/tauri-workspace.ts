import { Result } from "@praha/byethrow";
import { invoke } from "@tauri-apps/api/core";
import { Option } from "byenull";
import * as v from "valibot";

import {
  type CampaignWorkspace,
  type ConflictChoiceError,
  type NotePath,
  type RecoveryError,
  type TypedNoteEntry,
  campaignKey,
  conflict,
  conflictChoice,
  conflictId,
  defaultCreateDirectories,
  type WorkspaceError,
  lineEnding,
  markdownDestination,
  notePath,
  noteTitle,
  operationId,
  revision,
  workspaceHandle,
} from "./campaign-workspace";
import { noteType, parseNoteProperties } from "./note-properties";

const normalizedMarkdown = v.pipe(
  v.string(),
  v.check((markdown) => !markdown.includes("\r") && !/[\uD800-\uDFFF]/u.test(markdown)),
);

const catalogEntryWire = v.strictObject({
  path: notePath,
  title: v.pipe(v.string(), v.nonEmpty()),
  yamlFrontmatterLf: v.optional(normalizedMarkdown),
});

type CatalogEntryWire = v.InferOutput<typeof catalogEntryWire>;

function decodeNoteEntry({ path, title, yamlFrontmatterLf }: CatalogEntryWire): TypedNoteEntry {
  return {
    path,
    title,
    properties: parseNoteProperties(Option.some(yamlFrontmatterLf)),
  };
}

function directorySpelling(defaultName: string) {
  return v.pipe(
    v.string(),
    v.check((name) => name.toLowerCase() === defaultName.toLowerCase()),
  );
}

const createDirectories = v.strictObject({
  general: directorySpelling(defaultCreateDirectories.general),
  session: directorySpelling(defaultCreateDirectories.session),
  npc: directorySpelling(defaultCreateDirectories.npc),
  room: directorySpelling(defaultCreateDirectories.room),
  location: directorySpelling(defaultCreateDirectories.location),
  item: directorySpelling(defaultCreateDirectories.item),
  faction: directorySpelling(defaultCreateDirectories.faction),
});

const catalog = v.nullable(
  v.strictObject({
    workspace: workspaceHandle,
    key: campaignKey,
    notes: v.array(v.pipe(catalogEntryWire, v.transform(decodeNoteEntry))),
    createDirectories,
  }),
);

const readRequest = v.strictObject({ workspace: workspaceHandle, path: notePath });

const conflictRequest = v.strictObject({
  workspace: workspaceHandle,
  conflictId,
  choice: conflictChoice,
});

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

const draftFields = {
  workspace: workspaceHandle,
  path: notePath,
  base: revision,
};

const draftRequest = v.strictObject({
  ...draftFields,
  steps: v.pipe(v.array(editStep), v.nonEmpty()),
});

const generalNoteFields = { target: notePath, title: noteTitle };

const newNoteRequest = v.strictObject({
  workspace: workspaceHandle,
  operationId,
  ...generalNoteFields,
});

const createRequest = v.strictObject({
  operationId,
  draft: v.strictObject({ ...draftFields, steps: v.array(editStep) }),
  plan: v.strictObject({
    ...generalNoteFields,
    destination: markdownDestination,
    linkEdit: rangeEdit,
    noteType,
    initialMarkdownLf: normalizedMarkdown,
  }),
});

const message = v.pipe(v.string(), v.nonEmpty());

const saveReceipt = v.strictObject({ revision, recoveryWarning: v.optional(message) });
const createReceipt = v.strictObject({ path: notePath, revision });

const snapshot = v.pipe(
  v.strictObject({
    path: notePath,
    revision,
    markdownLf: normalizedMarkdown,
    lineEndings: v.array(lineEnding),
  }),
  v.check(
    ({ markdownLf, lineEndings }) => markdownLf.split("\n").length - 1 === lineEndings.length,
  ),
);

const draftOpen = v.variant("kind", [
  v.strictObject({ kind: v.literal("ready"), snapshot }),
  v.strictObject({ kind: v.literal("needs-review"), conflict }),
]);

const conflictResolution = v.pipe(
  v.strictObject({
    choice: conflictChoice,
    snapshot: v.nullable(snapshot),
    recoveryWarning: v.optional(message),
  }),
  v.check((receipt) => receipt.snapshot !== null || receipt.choice === "external"),
);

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
  v.strictObject({ kind: v.literal("path-taken"), path: notePath }),
  v.strictObject({ kind: v.picklist(["folder-unavailable", "note-unavailable"]), message }),
]);

const replyEnvelope = v.variant("status", [
  v.strictObject({ status: v.literal("ok"), value: v.unknown() }),
  v.strictObject({ status: v.literal("error"), error: workspaceError }),
]);

type CommandArgs =
  | v.InferOutput<typeof readRequest>
  | v.InferOutput<typeof conflictRequest>
  | { request: v.InferOutput<typeof newNoteRequest> }
  | { request: v.InferOutput<typeof createRequest> }
  | { draft: v.InferOutput<typeof draftRequest> };

type InvokeCommand = (command: string, args?: CommandArgs) => ReturnType<typeof invoke>;

const invalidReply: RecoveryError = {
  kind: "invalid-request",
  message: "Prep Vibe received an invalid response from its local workspace.",
};

const unconfirmedChoice = {
  kind: "unconfirmed",
  message: "Prep Vibe couldn’t confirm the choice. Choose again to check which version was kept.",
} satisfies ConflictChoiceError;

function hasMismatchedConflict(error: WorkspaceError, path: NotePath) {
  return error.kind === "conflict" && error.conflict.path !== path;
}

export function createCampaignWorkspace(invokeCommand: InvokeCommand = invoke): CampaignWorkspace {
  async function call<T extends v.GenericSchema, E = WorkspaceError>(
    command: string,
    value: T,
    args?: CommandArgs,
    unconfirmed?: E,
  ): Result.ResultAsync<v.InferOutput<T>, WorkspaceError | E> {
    try {
      const reply = v.safeParse(replyEnvelope, await invokeCommand(command, args));

      if (!reply.success) {
        return Result.fail(unconfirmed ?? invalidReply);
      }

      if (reply.output.status === "error") {
        return Result.fail(reply.output.error);
      }

      const parsed = v.safeParse(value, reply.output.value);

      return parsed.success
        ? Result.succeed(parsed.output)
        : Result.fail(unconfirmed ?? invalidReply);
    } catch {
      return Result.fail(
        unconfirmed ?? {
          kind: "recovery-needed",
          message: "Prep Vibe couldn’t reach its local workspace. Try again.",
        },
      );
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

    return Result.succeed(Option.some(result.value));
  }

  return {
    openLast: () => open("open_last"),
    chooseAndOpen: () => open("choose_and_open"),
    async createNote(input) {
      const parsed = v.safeParse(newNoteRequest, input);

      if (!parsed.success) {
        return Result.fail(invalidReply);
      }

      const result = await call("create_note", snapshot, { request: parsed.output });

      const path = Result.isSuccess(result)
        ? result.value.path
        : result.error.kind === "path-taken"
          ? result.error.path
          : input.target;

      return path === input.target ? result : Result.fail(invalidReply);
    },
    async createAndLink(input) {
      const parsed = v.safeParse(createRequest, input);

      if (!parsed.success) {
        return Result.fail(invalidReply);
      }

      const result = await call("create_and_link", createReceipt, { request: parsed.output });

      if (Result.isSuccess(result)) {
        return result.value.path === input.plan.target ? result : Result.fail(invalidReply);
      }

      const error = result.error;

      if (error.kind === "path-taken") {
        return error.path === input.plan.target ? result : Result.fail(invalidReply);
      }

      if (hasMismatchedConflict(error, input.draft.path)) {
        return Result.fail(invalidReply);
      }

      return result;
    },
    async saveDraft(input) {
      const parsed = v.safeParse(draftRequest, input);

      if (!parsed.success) {
        return Result.fail({
          kind: "invalid-request",
          message: "Prep Vibe couldn’t prepare this edit for saving.",
        });
      }

      const result = await call("save_draft", saveReceipt, { draft: parsed.output });

      if (Result.isFailure(result) && hasMismatchedConflict(result.error, input.path)) {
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

      if (!parsed.success) {
        return Result.fail(invalidReply);
      }

      const result = await call(
        "apply_conflict_choice",
        conflictResolution,
        parsed.output,
        unconfirmedChoice,
      );

      if (Result.isSuccess(result)) {
        return result;
      }

      const error = v.safeParse(recoveryError, result.error);

      return Result.fail(error.success ? error.output : unconfirmedChoice);
    },
    async openDraft(workspace, path) {
      const parsed = v.safeParse(readRequest, { workspace, path });

      if (!parsed.success) {
        return Result.fail(invalidReply);
      }

      const result = await call("open_draft", draftOpen, parsed.output);

      if (Result.isSuccess(result)) {
        const opened =
          result.value.kind === "ready" ? result.value.snapshot : result.value.conflict;

        if (opened.path !== path) {
          return Result.fail(invalidReply);
        }
      }

      return result;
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
