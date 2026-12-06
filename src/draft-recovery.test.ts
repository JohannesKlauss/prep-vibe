import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { notePath, revision, workspaceHandle } from "./campaign-workspace";
import { NoteDraft } from "./draft";
import { draftRecovery } from "./draft-recovery";
import { createCampaignWorkspace } from "./tauri-workspace";

const handle = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const livePath = v.parse(notePath, "Notes/Session.md");
const recoveredPath = v.parse(notePath, "Notes/Recovered.md");
const liveRevision = v.parse(revision, "a".repeat(64));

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

type InvokeWorkspace = NonNullable<Parameters<typeof createCampaignWorkspace>[0]>;

function workspaceWithReceipts() {
  const calls = vi.fn<InvokeWorkspace>(async (command, args) => {
    switch (command) {
      case "apply_conflict_choice":
        return { status: "ok", value: { choice: "prep-vibe", snapshot: recovered } };
      case "save_draft":
        expect(args).toMatchObject({ draft: { base: liveRevision, path: livePath } });

        return { status: "ok", value: { revision: "c".repeat(64) } };
      default:
        throw new Error(`Unexpected workspace command ${command}`);
    }
  });

  return { workspace: createCampaignWorkspace(calls), calls };
}

it("opens a recovered note without advancing or clearing the displayed draft", async () => {
  const { workspace, calls } = workspaceWithReceipts();
  const draft = new NoteDraft(workspace, handle, livePath, liveRevision, () => {});
  const onAccepted = vi.fn();
  const recovery = draftRecovery(() => {});
  recovery.openRecovered(conflict);

  draft.append({ changes: [{ fromUtf16: 0, toUtf16: 0, insertLf: "Live edit", lineEndings: [] }] });

  expect(
    await recovery.choose(
      "prep-vibe",
      { workspace, handle, active: { draft, path: livePath } },
      onAccepted,
    ),
  ).toBe(true);
  expect(onAccepted).toHaveBeenCalledWith({ kind: "open", snapshot: recovered, warning: "" });
  expect(await draft.flush()).toBe(true);
  expect(calls).toHaveBeenCalledTimes(2);
});

it("leaves a review open when the receipt belongs to a different note", async () => {
  const { workspace } = workspaceWithReceipts();
  const publish = vi.fn();
  const accept = vi.fn();
  const recovery = draftRecovery(publish);
  const review = { ...conflict, path: livePath };
  recovery.openRecovered(review);

  expect(await recovery.choose("prep-vibe", { workspace, handle }, accept)).toBe(false);
  expect(accept).not.toHaveBeenCalled();
  expect(publish).toHaveBeenLastCalledWith({
    kind: "ready",
    origin: "recovered",
    conflict: review,
    error: "Prep Vibe couldn’t confirm the selected version.",
  });
});

it("reports that a batch acknowledgement leaves a later change pending", async () => {
  let finishFirst = () => {};
  const waitForFirst = new Promise<void>((resolve) => (finishFirst = resolve));
  const onStatus = vi.fn();

  const { workspace: base } = workspaceWithReceipts();

  const workspace = {
    ...base,
    saveDraft: vi
      .fn<typeof base.saveDraft>()
      .mockImplementationOnce(async () => {
        await waitForFirst;

        return Result.succeed({ revision: v.parse(revision, "c".repeat(64)) });
      })
      .mockResolvedValueOnce(Result.fail({ kind: "write-failed", message: "Disk unavailable." })),
  };

  const draft = new NoteDraft(workspace, handle, livePath, liveRevision, onStatus);

  draft.append({ changes: [{ fromUtf16: 0, toUtf16: 0, insertLf: "First", lineEndings: [] }] });
  const flush = draft.flush();

  await vi.waitFor(() => expect(workspace.saveDraft).toHaveBeenCalledTimes(1));
  draft.append({ changes: [{ fromUtf16: 5, toUtf16: 5, insertLf: " later", lineEndings: [] }] });
  finishFirst();

  expect(await flush).toBe(false);
  expect(onStatus).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ kind: "saved", settled: false }),
  );
  expect(onStatus).toHaveBeenLastCalledWith({
    kind: "failed",
    error: { kind: "write-failed", message: "Disk unavailable." },
  });
});
