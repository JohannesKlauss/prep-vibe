import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  notePath,
  revision,
  workspaceHandle,
  type DraftChanges,
  type SaveOutcome,
} from "../workspace/campaign-workspace";
import { NoteDraft, type DraftStatus } from "./draft";
import { draftRecovery, type AcceptedResolution, type ConflictReview } from "./draft-recovery";
import { createCampaignWorkspace } from "../workspace/tauri-workspace";

const handle = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const livePath = v.parse(notePath, "Notes/Session.md");
const recoveredPath = v.parse(notePath, "Notes/Recovered.md");
const liveRevision = v.parse(revision, "a".repeat(64));
const savedRevision = v.parse(revision, "c".repeat(64));

const recovered = {
  path: recoveredPath,
  revision: v.parse(revision, "b".repeat(64)),
  markdownLf: "# Recovered",
  lineEndings: [],
};

const conflict = {
  id: "c1bde4dc-c92d-42dd-8d90-877b608fe6f3",
  path: recoveredPath,
  draftMarkdown: recovered.markdownLf,
  externalMarkdown: "# On disk",
};

const workspaceWithConflictReceipt = () => ({
  ...createCampaignWorkspace(async () => {
    throw new Error("Unexpected native workspace request");
  }),
  async applyConflictChoice() {
    return Result.succeed({ choice: "prep-vibe" as const, snapshot: recovered });
  },
});

it("opens the recovered note and leaves the displayed edit ready to save", async () => {
  const workspace = workspaceWithConflictReceipt();
  const draft = new NoteDraft(workspace, handle, livePath, liveRevision, () => {});
  const recovery = draftRecovery(() => {});
  const accepted: AcceptedResolution[] = [];
  recovery.openRecovered(conflict);
  draft.append(insertText("Live edit"));

  try {
    await recovery.choose(
      "prep-vibe",
      { workspace, handle, active: { draft, path: livePath } },
      (resolution) => accepted.push(resolution),
    );

    expect({ accepted, pending: draft.hasPendingEdits, revision: draft.savedRevision }).toEqual({
      accepted: [{ kind: "open", snapshot: recovered, warning: "" }],
      pending: true,
      revision: liveRevision,
    });
  } finally {
    // Clear the autosave timer without writing the unrelated edit.
    draft.accept(liveRevision);
    await draft.flush();
  }
});

it("leaves a review open when the receipt belongs to a different note", async () => {
  const workspace = workspaceWithConflictReceipt();
  let current: ConflictReview | undefined;
  const accepted: AcceptedResolution[] = [];
  const recovery = draftRecovery((review) => (current = review));
  const review = { ...conflict, path: livePath };
  recovery.openRecovered(review);

  await recovery.choose("prep-vibe", { workspace, handle }, (resolution) =>
    accepted.push(resolution),
  );

  expect({ accepted, current }).toEqual({
    accepted: [],
    current: {
      kind: "ready",
      origin: "recovered",
      conflict: review,
      error: "Prep Vibe couldn’t confirm the selected version.",
    },
  });
});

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

      const draft = new NoteDraft(workspace, handle, livePath, liveRevision, () => {});
      let offset = 0;

      try {
        const writes = edits.map((text) => {
          draft.append(insertText(text, offset));
          offset += text.length;

          return draft.recover();
        });

        await scheduler.waitFor(Promise.all(writes));

        expect(persisted).toEqual(edits);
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
