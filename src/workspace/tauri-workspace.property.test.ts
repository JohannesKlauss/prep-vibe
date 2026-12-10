import fc from "fast-check";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import {
  markdownDestination,
  notePath,
  noteTitle,
  revision,
  workspaceHandle,
  type DraftChanges,
  type EditStep,
  type LineEnding,
  type RenameReceipt,
  type RenameRequest,
  type Snapshot,
  type TypedCreateRequest,
} from "./campaign-workspace";
import {
  deleteOperationId,
  deletionId,
  type DeleteNoteRequest,
} from "../campaign/deletion/note-deletion-contract";
import { createCampaignWorkspace } from "./tauri-workspace";

const handle = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const path = v.parse(notePath, "Notes/Scene.md");
const otherPath = v.parse(notePath, "Notes/Other.md");
const base = v.parse(revision, "a".repeat(64));
const nextRevision = v.parse(revision, "b".repeat(64));

const line = fc.string({
  unit: fc.constantFrom("a", "🧭", "e\u0301", "漢", "\u2028", " ", "*"),
});

const ending = fc.constantFrom<LineEnding>("lf", "crlf", "cr");

const markdown = fc.tuple(fc.array(fc.tuple(line, ending)), line).map(([terminated, last]) => ({
  markdownLf: [...terminated.map(([text]) => text), last].join("\n"),
  lineEndings: terminated.map(([, kind]) => kind),
}));

const snapshot = fc
  .tuple(markdown, fc.option(fc.boolean(), { nil: undefined }))
  .map(([source, hasBom]): Snapshot => ({ ...source, path, revision: base, hasBom }));

const editStep = fc.tuple(line, markdown, markdown).map(([prefix, first, second]): EditStep => {
  const start = prefix.length;
  const afterEmoji = start + "🧭".length;

  return {
    changes: [
      {
        fromUtf16: start,
        toUtf16: afterEmoji,
        insertLf: first.markdownLf,
        lineEndings: first.lineEndings,
      },
      {
        fromUtf16: afterEmoji,
        toUtf16: afterEmoji + 1,
        insertLf: second.markdownLf,
        lineEndings: second.lineEndings,
      },
    ],
  };
});

const draft = fc
  .array(editStep, { minLength: 1 })
  .map((steps): DraftChanges => ({ workspace: handle, path, base, steps }));

it("accepts a rename receipt only for the requested move and exact rewrite set", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uuid(), snapshot, editStep, async (id, saved, edit) => {
      const requestedPath = v.parse(notePath, "Notes/Café.md");
      const diskPath = v.parse(notePath, "Notes/Cafe\u0301.md");

      const request: RenameRequest = {
        workspace: handle,
        operationId: id,
        move: { from: path, to: requestedPath },
        base,
        rewrites: [{ source: path, base, edit }],
      };

      const receipt: RenameReceipt = {
        operationId: id,
        move: { from: path, to: diskPath },
        revision: nextRevision,
        rewritten: [
          { source: path, snapshot: { ...saved, path: diskPath, revision: nextRevision } },
        ],
      };

      const invoke = vi.fn(async () => ({ status: "ok", value: receipt }));
      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.renameNote(request)).toBeSuccess((value) =>
        expect(value).toEqual(receipt),
      );
      expect(invoke.mock.calls).toEqual([["rename_note", { request }]]);

      for (const mismatch of [
        { ...receipt, operationId: handle },
        { ...receipt, move: { from: path, to: otherPath } },
        { ...receipt, revision: base },
        { ...receipt, rewritten: [] },
        { ...receipt, rewritten: [...receipt.rewritten, ...receipt.rewritten] },
        { ...receipt, rewritten: [{ source: otherPath, snapshot: receipt.rewritten[0].snapshot }] },
      ]) {
        invoke.mockResolvedValueOnce({ status: "ok", value: mismatch });
        expect(await workspace.renameNote(request)).toBeFailure((error) =>
          expect(error).toMatchObject({ kind: "resume-required", operationId: id }),
        );
      }

      invoke.mockRejectedValueOnce(new Error("Lost reply"));
      expect(await workspace.renameNote(request)).toBeFailure((error) =>
        expect(error).toMatchObject({ kind: "resume-required", operationId: id }),
      );
    }),
  );
});

it("returns a confirmed rename rejection with its workspace error", async () => {
  const cause = { kind: "path-taken", path: otherPath };
  const invoke = vi.fn(async () => ({ status: "error", error: { kind: "rejected", cause } }));
  const workspace = createCampaignWorkspace(invoke);

  const result = await workspace.renameNote({
    workspace: handle,
    operationId: handle,
    move: { from: path, to: otherPath },
    base,
    rewrites: [],
  });

  expect(result).toBeFailure((error) => expect(error).toEqual({ kind: "rejected", cause }));
});

it("sends the exact ordered draft to save and recovery and decodes each acknowledgement", async () => {
  await fc.assert(
    fc.asyncProperty(draft, fc.option(fc.uuid(), { nil: undefined }), async (request, warning) => {
      const receipt =
        warning === undefined
          ? { revision: nextRevision }
          : { revision: nextRevision, recoveryWarning: warning };

      const invoke = vi.fn(async (command: string) => ({
        status: "ok",
        value: command === "save_draft" ? receipt : null,
      }));

      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.saveDraft(request)).toBeSuccess((value) =>
        expect(value).toEqual(receipt),
      );
      expect(await workspace.recoverDraft(request)).toBeSuccess((value) =>
        expect(value).toBeUndefined(),
      );
      expect(invoke.mock.calls).toEqual([
        ["save_draft", { draft: request }],
        ["recover_draft", { draft: request }],
      ]);
    }),
  );
});

const invalidSteps = [
  {
    name: "an extra line ending",
    change: ({ changes: [first, second] }: EditStep): EditStep => ({
      changes: [{ ...first, lineEndings: [...first.lineEndings, "lf"] }, second],
    }),
  },
  {
    name: "a missing line ending",
    change: ({ changes: [first, second] }: EditStep): EditStep => ({
      changes: [{ ...first, insertLf: first.insertLf + "\n" }, second],
    }),
  },
  {
    name: "an inverted range",
    change: ({ changes: [first, second] }: EditStep): EditStep => ({
      changes: [{ ...first, fromUtf16: first.toUtf16 + 1 }, second],
    }),
  },
  {
    name: "overlapping ranges",
    change: ({ changes: [first, second] }: EditStep): EditStep => ({
      changes: [first, { ...second, fromUtf16: first.fromUtf16 }],
    }),
  },
  {
    name: "an isolated UTF-16 surrogate",
    change: ({ changes: [first, second] }: EditStep): EditStep => ({
      changes: [{ ...first, insertLf: first.insertLf + "\ud800" }, second],
    }),
  },
];

it.each(invalidSteps)("rejects $name before invoking save or recovery", async ({ change }) => {
  await fc.assert(
    fc.asyncProperty(draft, async (request) => {
      const [first, ...later] = request.steps;
      const invalid = { ...request, steps: [change(first), ...later] };
      const invoke = vi.fn(async () => ({ status: "ok", value: null }));
      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.saveDraft(invalid)).toBeFailure((error) =>
        expect(error.kind).toBe("invalid-request"),
      );
      expect(await workspace.recoverDraft(invalid)).toBeFailure((error) =>
        expect(error.kind).toBe("invalid-request"),
      );
      expect(invoke).not.toHaveBeenCalled();
    }),
  );
});

it("reads the exact snapshot for a note and its ready draft", async () => {
  await fc.assert(
    fc.asyncProperty(snapshot, async (value) => {
      const ready = { kind: "ready", snapshot: value };

      const invoke = vi.fn(async (command: string) => ({
        status: "ok",
        value: command === "read_note" ? value : ready,
      }));

      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.readNote(handle, path)).toBeSuccess((note) =>
        expect(note).toEqual(value),
      );
      expect(await workspace.openDraft(handle, path)).toBeSuccess((draft) =>
        expect(draft).toEqual(ready),
      );
      expect(invoke.mock.calls).toEqual([
        ["read_note", { workspace: handle, path }],
        ["open_draft", { workspace: handle, path }],
      ]);
    }),
  );
});

const invalidSnapshots = [
  { name: "a different note path", change: (value: Snapshot) => ({ ...value, path: otherPath }) },
  {
    name: "an extra ending",
    change: (value: Snapshot) => ({ ...value, lineEndings: [...value.lineEndings, "lf"] }),
  },
  {
    name: "a CR in normalized text",
    change: (value: Snapshot) => ({ ...value, markdownLf: value.markdownLf + "\r" }),
  },
  { name: "a non-boolean BOM flag", change: (value: Snapshot) => ({ ...value, hasBom: 1 }) },
];

it.each(invalidSnapshots)("rejects a snapshot with $name from either read", async ({ change }) => {
  await fc.assert(
    fc.asyncProperty(snapshot, async (value) => {
      const invalid = change(value);

      const workspace = createCampaignWorkspace(async (command) => ({
        status: "ok",
        value: command === "read_note" ? invalid : { kind: "ready", snapshot: invalid },
      }));

      expect(await workspace.readNote(handle, path)).toBeFailure((error) =>
        expect(error.kind).toBe("invalid-request"),
      );
      expect(await workspace.openDraft(handle, path)).toBeFailure((error) =>
        expect(error.kind).toBe("invalid-request"),
      );
    }),
  );
});

it.each([
  { name: "the requested note", receivedPath: path, errorKind: "conflict" },
  { name: "another note", receivedPath: otherPath, errorKind: "recovery-needed" },
])("reports $errorKind for a save conflict about $name", async ({ receivedPath, errorKind }) => {
  await fc.assert(
    fc.asyncProperty(draft, async (request) => {
      const conflict = { kind: "conflict", path: receivedPath, message: "The note changed." };
      const workspace = createCampaignWorkspace(async () => ({ status: "error", error: conflict }));
      const expected = errorKind === "conflict" ? conflict : { kind: "recovery-needed" };

      const saved = await workspace.saveDraft(request);

      expect(saved).toBeFailure((error) => expect(error).toMatchObject(expected));
    }),
  );
});

it("reports a recovery conflict when opening a draft", async () => {
  const error = { kind: "conflict", path, message: "A recovery copy needs attention." };
  const workspace = createCampaignWorkspace(async () => ({ status: "error", error }));

  expect(await workspace.openDraft(handle, path)).toBeFailure((failure) =>
    expect(failure).toEqual(error),
  );
});

it("passes the exact create-and-link request and rejects a receipt for a different note", async () => {
  await fc.assert(
    fc.asyncProperty(draft, markdown, fc.uuid(), async (draft, starter, operationId) => {
      const plan: TypedCreateRequest["plan"] = {
        title: v.parse(noteTitle, "New room 🧭"),
        target: v.parse(notePath, "Rooms/New room 🧭.md"),
        noteType: "room",
        initialMarkdownLf: starter.markdownLf,
        destination: v.parse(markdownDestination, "../Rooms/New%20room%20%F0%9F%A7%AD.md"),
        linkEdit: { fromUtf16: 0, toUtf16: 0, insertLf: "[Room]", lineEndings: [] },
      };

      const request = { operationId, draft, plan };
      const receipt = { path: plan.target, revision: nextRevision };

      const invoke = vi
        .fn()
        .mockResolvedValueOnce({ status: "ok", value: receipt })
        .mockResolvedValueOnce({ status: "ok", value: { ...receipt, path: otherPath } });

      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.createAndLink(request)).toBeSuccess((value) =>
        expect(value).toEqual(receipt),
      );
      expect(await workspace.createAndLink(request)).toBeFailure((error) =>
        expect(error.kind).toBe("recovery-needed"),
      );
      expect(invoke.mock.calls).toEqual([
        ["create_and_link", { request }],
        ["create_and_link", { request }],
      ]);
    }),
  );
});

it("requires unique observed notes including the deletion target", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uniqueArray(fc.uuid(), { minLength: 1 }), async (ids) => {
      const target = { path, revision: base };

      const siblings = ids.map((id) => ({
        path: v.parse(notePath, `Notes/${id}.md`),
        revision: base,
      }));

      const request: DeleteNoteRequest = {
        workspace: handle,
        operationId: v.parse(deleteOperationId, "f09d576e-ef81-4459-a824-28f148109ce4"),
        target: path,
        observed: [...siblings, target],
        rewrites: [],
      };

      const receipt = {
        deletionId: v.parse(deletionId, "9e3253b2-c78e-4734-9c48-f48951c70c58"),
        target: path,
        rewrites: [],
      };

      const invoke = vi.fn(async () => ({ status: "ok", value: receipt }));
      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.deleteNote(request)).toBeSuccess((value) =>
        expect(value).toEqual(receipt),
      );

      for (const observed of [siblings, [target, ...request.observed]]) {
        expect(await workspace.deleteNote({ ...request, observed })).toBeFailure((error) =>
          expect(error.kind).toBe("invalid-request"),
        );
      }

      expect(invoke.mock.calls).toEqual([["delete_note", { request }]]);
    }),
  );
});

it("decodes a restored snapshot and rejects a receipt with partial line endings", async () => {
  await fc.assert(
    fc.asyncProperty(snapshot, fc.uuid(), async (target, id) => {
      const request = {
        workspace: handle,
        operationId: v.parse(deleteOperationId, "f09d576e-ef81-4459-a824-28f148109ce4"),
        deletionId: v.parse(deletionId, id),
        rewrites: [] as const,
      };

      const receipt = { target, sources: [] };

      const invalid = {
        ...receipt,
        target: { ...target, lineEndings: [...target.lineEndings, "lf"] },
      };

      const invoke = vi
        .fn()
        .mockResolvedValueOnce({ status: "ok", value: receipt })
        .mockResolvedValueOnce({ status: "ok", value: invalid });

      const workspace = createCampaignWorkspace(invoke);

      expect(await workspace.restoreNote(request)).toBeSuccess((value) =>
        expect(value).toEqual(receipt),
      );
      expect(await workspace.restoreNote(request)).toBeFailure((error) =>
        expect(error.kind).toBe("recovery-needed"),
      );
      expect(invoke.mock.calls).toEqual([
        ["restore_note", { request }],
        ["restore_note", { request }],
      ]);
    }),
  );
});

it("checks a create receipt against the target sent even if the caller changes its request", async () => {
  const request = {
    workspace: handle,
    operationId: "f09d576e-ef81-4459-a824-28f148109ce4",
    target: path,
    title: v.parse(noteTitle, "Scene"),
    noteType: "general" as const,
    initialMarkdownLf: "",
  };

  const invoke = vi.fn(async () => ({
    status: "ok",
    value: { path: otherPath, revision: base, markdownLf: "", lineEndings: [] },
  }));

  const workspace = createCampaignWorkspace(invoke);
  expect(await workspace.createNote({ ...request, operationId: "" })).toBeFailure((error) =>
    expect(error.kind).toBe("invalid-request"),
  );
  expect(invoke).not.toHaveBeenCalled();

  const pending = workspace.createNote(request);
  request.target = otherPath;

  expect(await pending).toBeFailure((error) =>
    expect(error).toMatchObject({
      kind: "recovery-needed",
      message: expect.stringContaining(path),
    }),
  );
  expect(invoke.mock.calls).toEqual([["create_note", { request: { ...request, target: path } }]]);
});
