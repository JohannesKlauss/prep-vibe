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
import { deleteOperationId, deletionId } from "./note-deletion-contract";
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

const createDirectories = v.pipe(
  v.strictObject(v.entriesFromList(noteType.options, v.string())),
  v.check((directories) =>
    noteType.options.every(
      (type) => directories[type].toLowerCase() === defaultCreateDirectories[type].toLowerCase(),
    ),
  ),
);

const catalog = v.nullable(
  v.strictObject({
    workspace: workspaceHandle,
    key: campaignKey,
    notes: v.array(v.pipe(catalogEntryWire, v.transform(decodeNoteEntry))),
    createDirectories,
    deletionRecovery: v.optional(v.array(notePath)),
    deletionRecoveryWarning: v.optional(v.pipe(v.string(), v.nonEmpty())),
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

const rangeEdits = v.pipe(
  v.array(rangeEdit),
  v.nonEmpty(),
  v.check((changes) =>
    changes.every((change, index) => index === 0 || changes[index - 1].toUtf16 <= change.fromUtf16),
  ),
);

const editStep = v.strictObject({ changes: rangeEdits });

const draftFields = {
  workspace: workspaceHandle,
  path: notePath,
  base: revision,
};

const draftRequest = v.strictObject({
  ...draftFields,
  steps: v.pipe(v.array(editStep), v.nonEmpty()),
});

const typedNoteFields = {
  target: notePath,
  title: noteTitle,
  noteType,
  initialMarkdownLf: normalizedMarkdown,
};

const newNoteRequest = v.strictObject({
  workspace: workspaceHandle,
  operationId,
  ...typedNoteFields,
});

const createRequest = v.strictObject({
  operationId,
  draft: v.strictObject({ ...draftFields, steps: v.array(editStep) }),
  plan: v.strictObject({
    ...typedNoteFields,
    destination: markdownDestination,
    linkEdit: rangeEdit,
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

const noteVersion = v.strictObject({ path: notePath, revision });

function uniquePaths(paths: readonly NotePath[]) {
  return new Set(paths).size === paths.length;
}

const noteRewrites = v.pipe(
  v.array(v.strictObject({ base: noteVersion, changes: rangeEdits })),
  v.check((rewrites) => uniquePaths(rewrites.map(({ base }) => base.path))),
);

const deleteRequest = v.pipe(
  v.strictObject({
    workspace: workspaceHandle,
    operationId: deleteOperationId,
    target: notePath,
    observed: v.pipe(v.array(noteVersion), v.nonEmpty()),
    rewrites: noteRewrites,
  }),
  v.check(({ observed, target, rewrites }) => {
    const revisions = new Map(observed.map(({ path, revision }) => [path, revision]));

    return (
      revisions.has(target) &&
      revisions.size === observed.length &&
      rewrites.every(
        ({ base }) => base.path !== target && revisions.get(base.path) === base.revision,
      )
    );
  }),
);

const committedRewrite = v.pipe(
  v.strictObject({ snapshot, inverse: rangeEdits }),
  v.check(({ snapshot, inverse }) =>
    inverse.every(({ toUtf16 }) => toUtf16 <= snapshot.markdownLf.length),
  ),
);

const deleteReceipt = v.strictObject({
  deletionId,
  target: notePath,
  rewrites: v.array(committedRewrite),
});

const restoreRequest = v.strictObject({
  workspace: workspaceHandle,
  operationId: deleteOperationId,
  deletionId,
  rewrites: noteRewrites,
});

const restoreReceipt = v.strictObject({ target: snapshot, sources: v.array(snapshot) });

function matchesRewritePaths(expected: readonly NotePath[], actual: readonly NotePath[]) {
  return (
    actual.length === expected.length &&
    uniquePaths(actual) &&
    actual.every((path) => expected.includes(path))
  );
}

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

const deleteError = v.union([
  workspaceError,
  v.strictObject({
    kind: v.picklist([
      "unreadable-notes",
      "stale-preview",
      "restore-blocked",
      "rewrite-failed",
      "recovery-incomplete",
    ]),
    paths: v.pipe(v.array(notePath), v.nonEmpty()),
    message,
  }),
  v.strictObject({ kind: v.literal("trash-unavailable"), path: notePath, message }),
]);

const replyEnvelope = v.variant("status", [
  v.strictObject({ status: v.literal("ok"), value: v.unknown() }),
  v.strictObject({ status: v.literal("error"), error: v.unknown() }),
]);

type CommandArgs =
  | v.InferOutput<typeof readRequest>
  | v.InferOutput<typeof conflictRequest>
  | { request: v.InferOutput<typeof newNoteRequest> }
  | { request: v.InferOutput<typeof createRequest> }
  | { request: v.InferOutput<typeof deleteRequest> }
  | { request: v.InferOutput<typeof restoreRequest> }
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

function validateMutationReceipt<T, E>(
  result: Result.Result<T, E>,
  matches: (receipt: T) => boolean,
  unconfirmed: E,
) {
  if (Result.isFailure(result)) return result;

  return matches(result.value) ? result : Result.fail(unconfirmed);
}

export function createCampaignWorkspace(invokeCommand: InvokeCommand = invoke): CampaignWorkspace {
  async function invokeReply<T extends v.GenericSchema, E extends v.GenericSchema, F>(
    command: string,
    value: T,
    error: E,
    args?: CommandArgs,
    unconfirmed?: F,
  ): Result.ResultAsync<v.InferOutput<T>, v.InferOutput<E> | RecoveryError | F> {
    try {
      const reply = v.safeParse(replyEnvelope, await invokeCommand(command, args));

      if (!reply.success) {
        return Result.fail(unconfirmed ?? invalidReply);
      }

      if (reply.output.status === "error") {
        const parsed = v.safeParse(error, reply.output.error);

        return Result.fail(parsed.success ? parsed.output : (unconfirmed ?? invalidReply));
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

  function call<T extends v.GenericSchema, E = WorkspaceError>(
    command: string,
    value: T,
    args?: CommandArgs,
    unconfirmed?: E,
  ) {
    return invokeReply(command, value, workspaceError, args, unconfirmed);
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
    async deletionCatalog(workspace, path) {
      const parsed = v.safeParse(readRequest, { workspace, path });

      return parsed.success
        ? invokeReply("deletion_catalog", v.array(notePath), deleteError, parsed.output)
        : Result.fail(invalidReply);
    },
    async deleteNote(input) {
      const parsed = v.safeParse(deleteRequest, input);

      if (!parsed.success) return Result.fail(invalidReply);

      const unconfirmed = {
        kind: "recovery-incomplete" as const,
        paths: [input.target],
        message: "Prep Vibe couldn’t confirm the Trash move. Check this note in Finder or Trash.",
      };

      const result = await invokeReply(
        "delete_note",
        deleteReceipt,
        deleteError,
        { request: parsed.output },
        unconfirmed,
      );

      const paths = input.rewrites.map(({ base }) => base.path);

      return validateMutationReceipt(
        result,
        (receipt) =>
          receipt.target === input.target &&
          matchesRewritePaths(
            paths,
            receipt.rewrites.map(({ snapshot }) => snapshot.path),
          ),
        unconfirmed,
      );
    },
    async restoreNote(input) {
      const request = v.safeParse(restoreRequest, input);

      if (!request.success) return Result.fail(invalidReply);

      const paths = input.rewrites.map(({ base }) => base.path);

      const unconfirmed = {
        kind: "recovery-incomplete" as const,
        paths,
        message:
          "Prep Vibe couldn’t confirm the restoration. Try Restore again to check the result.",
      };

      const result = await invokeReply(
        "restore_note",
        restoreReceipt,
        deleteError,
        { request: request.output },
        unconfirmed,
      );

      return validateMutationReceipt(
        result,
        (receipt) =>
          matchesRewritePaths(
            paths,
            receipt.sources.map(({ path }) => path),
          ),
        unconfirmed,
      );
    },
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
