import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { expect, test, vi } from "vitest";
import { notePath, workspaceHandle } from "../../workspace/campaign-workspace";
import type { CampaignWorkspace } from "../../workspace/campaign-workspace";
import type { CapturedReturnPoint } from "./go-command";
import { GoNavigation } from "./go-navigation";

test("a failed linked-note read leaves the current draft and return point alone", async () => {
  const path = v.parse(notePath, "Notes/Session.md");
  const target = v.parse(notePath, "Notes/Missing.md");
  const handle = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
  const missing = { kind: "note-unavailable", message: "Missing note" } as const;

  const workspace = {
    readNote: async () => Result.fail(missing),
    openDraft: vi.fn<CampaignWorkspace["openDraft"]>(),
  };

  const position: CapturedReturnPoint = {
    sourceLength: 0,
    point: {
      path,
      selection: { anchor: 0, head: 0 },
      view: "formatted",
      viewport: { lineOffset: 0, topInset: 0, scrollLeft: 0 },
      focus: "editor",
    },
  };

  const editor = {
    captureReturnPoint: () => position,
    restoreReturnPoint: () => undefined,
    focusReturnPoint: () => false,
    insertTypedText: () => false,
    focus() {},
  };

  const session = { path };

  const host = {
    current: () => ({ session, editor, workspace, target, handle }),
    findEditor: () => editor,
    findSession: () => undefined,
    flushBeforeLeaving: vi.fn(async () => true),
    showLinkedNote: vi.fn(async () => {}),
    showSession() {},
    onStart() {},
    onViewChange() {},
    onOutcome: vi.fn(),
    onReturnSettled() {},
  };

  const navigation = new GoNavigation(host);
  await navigation.run("follow");

  expect(host.onOutcome).toHaveBeenCalledWith(Result.fail(missing));
  expect(workspace.openDraft).not.toHaveBeenCalled();
  expect(host.flushBeforeLeaving).not.toHaveBeenCalled();
  expect(host.showLinkedNote).not.toHaveBeenCalled();
  expect(navigation.view().canReturn).toBe(false);
});
