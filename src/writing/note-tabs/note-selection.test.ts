import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import {
  notePath,
  revision,
  type DraftOpen,
  type WorkspaceError,
} from "../../workspace/campaign-workspace";
import { loadNoteSelection, planNoteSelection, type SelectionAvailability } from "./note-selection";

const opened: DraftOpen = {
  kind: "ready",
  snapshot: {
    path: v.parse(notePath, "Notes/Door.md"),
    revision: v.parse(revision, "a".repeat(64)),
    markdownLf: "Door",
    lineEndings: [],
  },
};

const unavailable: WorkspaceError = { kind: "note-unavailable", message: "Note moved." };

it("reads only unmounted notes and flushes only when replacing with an untabbed note", () => {
  fc.assert(
    fc.property(fc.boolean(), fc.boolean(), (mounted, tabbed) => {
      const append = planNoteSelection("append", tabbed, mounted);
      const replace = planNoteSelection("replace", tabbed, mounted);

      expect(append).toEqual({ readDraft: !mounted, flushDraft: false });
      expect(replace).toEqual({ readDraft: !mounted, flushDraft: !tabbed });
    }),
  );
});

function selectionHost() {
  let availability: SelectionAvailability = "current";

  const host = {
    availability: () => availability,
    canLeave: () => true,
    read: vi.fn(async (): Result.ResultAsync<DraftOpen, WorkspaceError> => Result.succeed(opened)),
    flush: vi.fn(async () => true),
    blocked: vi.fn(),
    show: vi.fn(),
    report: vi.fn(),
  };

  return { host, supersede: () => (availability = "superseded") };
}

it.each([Result.succeed(opened), Result.fail(unavailable)])(
  "ignores a superseded read with a $type receipt",
  async (receipt) => {
    const { host, supersede } = selectionHost();
    host.read.mockResolvedValue(receipt);
    const loading = loadNoteSelection(planNoteSelection("replace", false, false), host);
    supersede();
    await loading;

    expect(host.flush).not.toHaveBeenCalled();
    expect(host.show).not.toHaveBeenCalled();
    expect(host.report).not.toHaveBeenCalled();
  },
);

it.each([true, false])("ignores a superseded flush when the save returns %s", async (saved) => {
  const { host, supersede } = selectionHost();
  host.flush.mockResolvedValue(saved);
  const loading = loadNoteSelection(planNoteSelection("replace", false, true), host);
  expect(host.flush).toHaveBeenCalledOnce();
  supersede();
  await loading;

  expect(host.read).not.toHaveBeenCalled();
  expect(host.show).not.toHaveBeenCalled();
  expect(host.blocked).not.toHaveBeenCalled();
});

it("reports a current read failure without flushing or leaving the note", async () => {
  const { host } = selectionHost();
  host.read.mockResolvedValue(Result.fail(unavailable));
  await loadNoteSelection(planNoteSelection("replace", false, false), host);

  expect(host.report).toHaveBeenCalledExactlyOnceWith(unavailable);
  expect(host.flush).not.toHaveBeenCalled();
  expect(host.show).not.toHaveBeenCalled();
});

it("shows a replacement only after its draft settles", async () => {
  const { host } = selectionHost();
  host.flush.mockResolvedValueOnce(false);
  const plan = planNoteSelection("replace", false, false);
  await loadNoteSelection(plan, host);
  expect(host.show).not.toHaveBeenCalled();
  expect(host.blocked).toHaveBeenCalledOnce();

  await loadNoteSelection(plan, host);
  expect(host.show).toHaveBeenCalledExactlyOnceWith(opened);
});
