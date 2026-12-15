import { Option } from "byenull";
import * as v from "valibot";

import {
  type NotePath,
  type RenameRequest,
  type TypedNoteEntry,
  campaignKey,
  defaultCreateDirectories,
  lineEnding,
  markdownDestination,
  notePath,
  noteTitle,
  operationId,
  revision,
  workspaceHandle,
} from "./campaign-workspace";
import { deleteOperationId, deletionId } from "../campaign/deletion/note-deletion-contract";
import { noteType, parseNoteProperties } from "../campaign/notes/note-properties";
import { pdfCatalog } from "./campaign-pdf-store";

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

export const catalog = v.nullable(
  v.strictObject({
    workspace: workspaceHandle,
    key: campaignKey,
    notes: v.array(v.pipe(catalogEntryWire, v.transform(decodeNoteEntry))),
    pdfs: pdfCatalog,
    createDirectories,
    deletionRecovery: v.optional(v.array(notePath)),
    deletionRecoveryWarning: v.optional(v.pipe(v.string(), v.nonEmpty())),
  }),
);

export const readRequest = v.strictObject({ workspace: workspaceHandle, path: notePath });
export const referenceSourcesRequest = v.strictObject({ workspace: workspaceHandle });

export const referenceSources = v.pipe(
  v.array(notePath),
  v.check((paths) => new Set(paths).size === paths.length),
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

const draftFields = {
  workspace: workspaceHandle,
  path: notePath,
  base: revision,
};

export const draftRequest = v.strictObject({
  ...draftFields,
  steps: v.pipe(v.array(editStep), v.nonEmpty()),
});

const typedNoteFields = {
  target: notePath,
  title: noteTitle,
  noteType,
  initialMarkdownLf: normalizedMarkdown,
};

export const newNoteRequest = v.strictObject({
  workspace: workspaceHandle,
  operationId,
  ...typedNoteFields,
});

export const createRequest = v.strictObject({
  operationId,
  draft: v.strictObject({ ...draftFields, steps: v.array(editStep) }),
  plan: v.strictObject({
    ...typedNoteFields,
    destination: markdownDestination,
    linkEdit: rangeEdit,
  }),
});

const message = v.pipe(v.string(), v.nonEmpty());

export const saveReceipt = v.strictObject({ revision, recoveryWarning: v.optional(message) });
const createReceipt = v.strictObject({ path: notePath, revision });

const snapshot = v.pipe(
  v.strictObject({
    path: notePath,
    revision,
    markdownLf: normalizedMarkdown,
    lineEndings: v.array(lineEnding),
    hasBom: v.optional(v.boolean()),
  }),
  v.check(
    ({ markdownLf, lineEndings }) => markdownLf.split("\n").length - 1 === lineEndings.length,
  ),
);

const noteVersion = v.strictObject({ path: notePath, revision });

const noteMove = v.strictObject({ from: notePath, to: notePath });

const referenceRewrite = v.strictObject({ source: notePath, base: revision, edit: editStep });

export const renameRequest = v.pipe(
  v.strictObject({
    workspace: workspaceHandle,
    operationId,
    move: noteMove,
    base: revision,
    rewrites: v.array(referenceRewrite),
  }),
  v.check(({ rewrites }) => new Set(rewrites.map(({ source }) => source)).size === rewrites.length),
);

const renameReceipt = v.strictObject({
  operationId,
  move: noteMove,
  revision,
  rewritten: v.array(v.strictObject({ source: notePath, snapshot })),
});

type RenameReceiptWire = v.InferOutput<typeof renameReceipt>;

function rewriteSetMatches(receipt: RenameReceiptWire, request: RenameRequest) {
  const expected = new Set(request.rewrites.map(({ source }) => source));

  return (
    receipt.rewritten.length === expected.size &&
    receipt.rewritten.every(({ source, snapshot }) => {
      if (!expected.delete(source)) return false;

      return source === receipt.move.from
        ? snapshot.path === receipt.move.to && snapshot.revision === receipt.revision
        : snapshot.path === source;
    })
  );
}

export function renameReceiptFor(request: RenameRequest) {
  return v.pipe(
    renameReceipt,
    v.check(
      (receipt) =>
        receipt.operationId === request.operationId &&
        receipt.move.from === request.move.from &&
        receipt.move.to.normalize() === request.move.to.normalize() &&
        rewriteSetMatches(receipt, request),
    ),
  );
}

export const deleteRequest = v.pipe(
  v.strictObject({
    workspace: workspaceHandle,
    operationId: deleteOperationId,
    target: notePath,
    observed: v.pipe(v.array(noteVersion), v.nonEmpty()),
    rewrites: v.strictTuple([]),
  }),
  v.check(
    ({ observed, target }) =>
      observed.some(({ path }) => path === target) &&
      new Set(observed.map(({ path }) => path)).size === observed.length,
  ),
);

const deleteReceipt = v.strictObject({
  deletionId,
  target: notePath,
  rewrites: v.strictTuple([]),
});

export const restoreRequest = v.strictObject({
  workspace: workspaceHandle,
  operationId: deleteOperationId,
  deletionId,
  rewrites: v.strictTuple([]),
});

export const restoreReceipt = v.strictObject({ target: snapshot, sources: v.strictTuple([]) });

const draftOpen = v.strictObject({ kind: v.literal("ready"), snapshot });

const conflictError = v.strictObject({
  kind: v.literal("conflict"),
  path: notePath,
  message: v.string(),
});

export const recoveryError = v.union([
  v.strictObject({
    kind: v.picklist(["invalid-request", "recovery-needed", "write-failed"]),
    message,
  }),
  conflictError,
]);

export const workspaceError = v.union([
  recoveryError,
  v.strictObject({ kind: v.literal("path-taken"), path: notePath }),
  v.strictObject({ kind: v.picklist(["folder-unavailable", "note-unavailable"]), message }),
]);

export function renameErrorFor(request: RenameRequest) {
  return v.variant("kind", [
    v.strictObject({ kind: v.literal("rejected"), cause: workspaceError }),
    v.pipe(
      v.strictObject({ kind: v.literal("resume-required"), operationId, message }),
      v.check((failure) => failure.operationId === request.operationId),
    ),
  ]);
}

export const deleteError = v.union([
  workspaceError,
  v.strictObject({
    kind: v.picklist([
      "unreadable-notes",
      "stale-preview",
      "restore-blocked",
      "recovery-incomplete",
    ]),
    paths: v.pipe(v.array(notePath), v.nonEmpty()),
    message,
  }),
  v.strictObject({ kind: v.literal("trash-unavailable"), path: notePath, message }),
]);

export function snapshotFor(path: NotePath) {
  return v.pipe(
    snapshot,
    v.check((note) => note.path === path),
  );
}

export function draftOpenFor(path: NotePath) {
  return v.pipe(
    draftOpen,
    v.check((opened) => opened.snapshot.path === path),
  );
}

export function creationReceiptFor(target: NotePath) {
  return v.pipe(
    createReceipt,
    v.check((receipt) => receipt.path === target),
  );
}

export function deletionReceiptFor(target: NotePath) {
  return v.pipe(
    deleteReceipt,
    v.check((receipt) => receipt.target === target),
  );
}

export function saveError(path: NotePath) {
  return v.pipe(
    workspaceError,
    v.check((error) => error.kind !== "conflict" || error.path === path),
  );
}

export function creationError(target: NotePath, source?: NotePath) {
  return v.pipe(
    source === undefined ? workspaceError : saveError(source),
    v.check((error) => error.kind !== "path-taken" || error.path === target),
  );
}
