import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import {
  notePath,
  noteTitle,
  markdownDestination,
  revision,
  workspaceHandle,
  type DraftChanges,
  type SaveOutcome,
} from "../workspace/campaign-workspace";
import { NoteDraft, type DraftStatus } from "./draft";
import { createCampaignWorkspace } from "../workspace/tauri-workspace";

const handle = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const livePath = v.parse(notePath, "Notes/Session.md");
const liveRevision = v.parse(revision, "a".repeat(64));
const savedRevision = v.parse(revision, "c".repeat(64));

it("keeps edits made during a save pending if the following save fails", async () => {
  const started = deferred<void>();
  const finish = deferred<SaveOutcome>();
  const statuses: DraftStatus[] = [];
  const failure = { kind: "write-failed", message: "Disk unavailable." } as const;

  const workspace = {
    ...createCampaignWorkspace(async () => {
      throw new Error("Unexpected native workspace request");
    }),
    async saveDraft(request: DraftChanges): Promise<SaveOutcome> {
      if (request.base === liveRevision) {
        started.resolve();

        return finish.promise;
      }

      return Result.fail(failure);
    },
    async recoverDraft() {
      return Result.succeed(undefined);
    },
  };

  const draft = new NoteDraft(workspace, handle, livePath, liveRevision, (status) =>
    statuses.push(status),
  );

  draft.append(insertText("First"));

  const flushed = draft.flush();
  await started.promise;
  draft.append(insertText(" later", 5));
  finish.resolve(Result.succeed({ revision: savedRevision }));

  expect({ flushed: await flushed, pending: draft.hasPendingEdits, statuses }).toEqual({
    flushed: false,
    pending: true,
    statuses: [
      { kind: "saved", settled: false },
      { kind: "failed", error: failure },
    ],
  });
});

it("keeps the newest local recovery copy when writes can complete out of order", async () => {
  const edit = fc.string({ unit: "grapheme", minLength: 1 });

  await fc.assert(
    fc.asyncProperty(fc.scheduler(), fc.array(edit, { minLength: 2 }), async (scheduler, edits) => {
      const persisted: string[] = [];
      const durable: string[][] = [];
      const write = scheduler.scheduleFunction(async (request: DraftChanges) => request.steps);

      const workspace = {
        ...createCampaignWorkspace(async () => {
          throw new Error("Unexpected native workspace request");
        }),
        async recoverDraft(request: DraftChanges) {
          const steps = await write(request);
          persisted.splice(
            0,
            persisted.length,
            ...steps.flatMap(({ changes }) => changes.map(({ insertLf }) => insertLf)),
          );

          return Result.succeed(undefined);
        },
      };

      const draft = new NoteDraft(
        workspace,
        handle,
        livePath,
        liveRevision,
        () => {},
        () => durable.push([...persisted]),
      );

      let offset = 0;

      try {
        const writes = edits.map((text) => {
          draft.append(insertText(text, offset));
          offset += text.length;

          return draft.recover();
        });

        await scheduler.waitFor(Promise.all(writes));

        expect(persisted).toEqual(edits);
        expect(durable).toEqual([edits]);
      } finally {
        draft.accept(liveRevision);
        await draft.flush();
      }
    }),
  );
});

function insertText(text: string, fromUtf16 = 0) {
  return { changes: [{ fromUtf16, toUtf16: fromUtf16, insertLf: text, lineEndings: [] }] };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;

  const promise = new Promise<Value>((finish) => {
    resolve = finish;
  });

  return { promise, resolve };
}

it("returns the save error after failed recovery and retains the pending draft", async () => {
  const saveError = { kind: "write-failed", message: "Disk unavailable." } as const;
  const recoveryError = { kind: "write-failed", message: "Recovery unavailable." } as const;
  const attempts: string[] = [];

  const workspace = {
    ...createCampaignWorkspace(),
    async saveDraft() {
      attempts.push("save");

      return Result.fail(saveError);
    },
    async recoverDraft() {
      attempts.push("recover");

      return Result.fail(recoveryError);
    },
  };

  const draft = new NoteDraft(workspace, handle, livePath, liveRevision, () => {});

  draft.append(insertText("Keep this edit"));

  expect(await draft.saveOrRecoverResult()).toBeFailure((error) =>
    expect(error).toEqual(saveError),
  );
  expect(draft.hasPendingEdits).toBe(true);
  expect(attempts.at(0)).toBe("save");
  expect(attempts.at(-1)).toBe("recover");
});

it("keeps the query and skips create-and-link when its source draft cannot be saved", async () => {
  const writeError = { kind: "write-failed", message: "Disk is full" } as const;
  const createAndLink = vi.fn<ReturnType<typeof createCampaignWorkspace>["createAndLink"]>();

  const workspace = {
    ...createCampaignWorkspace(),
    createAndLink,
    saveDraft: async () => Result.fail(writeError),
    recoverDraft: async () => Result.succeed(undefined),
  };

  const draft = new NoteDraft(workspace, handle, livePath, liveRevision, () => {});
  draft.append(insertText("@Door"));

  const outcome = await draft.createAndLink({
    title: v.parse(noteTitle, "Door"),
    target: v.parse(notePath, "Notes/Door.md"),
    noteType: "general",
    initialMarkdownLf: "# Door",
    destination: v.parse(markdownDestination, "Door.md"),
    linkEdit: { fromUtf16: 0, toUtf16: 5, insertLf: "[Door](Door.md)", lineEndings: [] },
  });

  expect(outcome).toBeFailure((error) => expect(error).toEqual(writeError));
  expect(createAndLink).not.toHaveBeenCalled();
  expect(draft.hasPendingEdits).toBe(true);
  expect(draft.savedRevision).toBe(liveRevision);
});

it("reports a conflict and leaves the pending draft without retrying", async () => {
  const conflict = {
    kind: "conflict",
    path: livePath,
    message: "The note changed on disk.",
  } as const;

  const saveDraft = vi.fn(async () => Result.fail(conflict));
  const recoverDraft = vi.fn(async () => Result.succeed(undefined));
  const status = vi.fn();

  const draft = new NoteDraft(
    { ...createCampaignWorkspace(), saveDraft, recoverDraft },
    handle,
    livePath,
    liveRevision,
    status,
  );

  draft.append(insertText("First"));
  expect(await draft.flush()).toBe(false);
  draft.append(insertText(" later", 5));
  await draft.retry();
  expect(await draft.flush()).toBe(false);

  expect(saveDraft).toHaveBeenCalledOnce();
  expect(status).toHaveBeenCalledWith({ kind: "failed", error: conflict });
  expect(draft.hasPendingEdits).toBe(true);
  expect(await draft.recoverBeforeClose()).toBe("can-close");
  expect(recoverDraft.mock.calls.length).toBeGreaterThan(0);
});
