import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { createCampaignWorkspace } from "./tauri-workspace";
import {
  chooseCampaign,
  groupNotes,
  restoreLastCampaign,
  selectNote,
  notePath,
  revision,
  workspaceHandle,
} from "./campaign-workspace";

const workspaceId = "703eec14-9415-4037-bb19-e656d326d98e";
const sessionPath = "Sessions/Signal.md";

const catalog = {
  workspace: workspaceId,
  key: "b".repeat(64),
  notes: [
    { path: sessionPath, title: "Signal at Glass Station" },
    { path: "Notes/Portability.md", title: "Portability" },
    { path: "Welcome.md", title: "Welcome" },
    { path: "Notes/Archive/Hints.md", title: "Hints" },
  ],
};

const snapshot = {
  path: sessionPath,
  revision: "a".repeat(64),
  markdownLf: "# Signal at Glass Station\nSecond line\n",
  lineEndings: ["crlf", "cr"],
};

type WorkspaceRequest = Parameters<NonNullable<Parameters<typeof createCampaignWorkspace>[0]>>[1];

function isSessionRequest(args: WorkspaceRequest) {
  if (!args || !("path" in args)) {
    return false;
  }

  return args.workspace === workspaceId && args.path === sessionPath;
}

function rememberedWorkspace() {
  return createCampaignWorkspace(async (command, args) => {
    if (command === "open_last") {
      return { status: "ok", value: catalog };
    }

    if (isSessionRequest(args)) {
      switch (command) {
        case "read_note":
          return { status: "ok", value: snapshot };
        case "open_draft":
          return { status: "ok", value: { kind: "ready", snapshot } };
      }
    }

    throw new Error("Unrecognized workspace request");
  });
}

async function restoreRememberedCampaign(workspace: ReturnType<typeof rememberedWorkspace>) {
  const restored = await restoreLastCampaign(workspace);

  if (Result.isFailure(restored) || Option.isNone(restored.value)) {
    throw new Error("Expected a remembered campaign");
  }

  return restored.value.value;
}

describe("campaign workspace", () => {
  it("restores and groups the relative note catalog and reads a normalized snapshot", async () => {
    const workspace = rememberedWorkspace();
    const campaign = await restoreRememberedCampaign(workspace);
    expect(campaign.key).toBe(catalog.key);
    expect(groupNotes(campaign.notes).map((group) => group.label)).toEqual([
      "Campaign",
      "Notes",
      "Notes/Archive",
      "Sessions",
    ]);
    const session = campaign.notes.find((note) => note.path === sessionPath);
    expect.assert(session, "Expected the session note in the restored campaign");

    expect(await workspace.readNote(campaign.workspace, session.path)).toBeSuccess((value) => {
      expect(value).toEqual(snapshot);
    });
    expect(await selectNote(workspace, campaign, session.path)).toBeSuccess((value) => {
      expect(value).toEqual({ kind: "ready", snapshot });
    });
  });

  it("represents a missing last campaign and a cancelled chooser as successful absence", async () => {
    const workspace = createCampaignWorkspace(async () => ({ status: "ok", value: null }));

    expect(await restoreLastCampaign(workspace)).toBeSuccess((campaign) => {
      expect(campaign).toBeNone();
    });
    expect(await chooseCampaign(workspace)).toBeSuccess((campaign) => {
      expect(campaign).toBeNone();
    });
  });

  it("rejects malformed catalog paths received over IPC before using them", async () => {
    const workspace = createCampaignWorkspace(async () => ({
      status: "ok",
      value: { ...catalog, notes: [{ path: "/outside.md", title: "Outside" }] },
    }));

    expect(await restoreLastCampaign(workspace)).toBeFailure((error) => {
      expect(error.kind).toBe("invalid-request");
    });
  });
});

it("validates range edits before IPC and accepts only a valid revision receipt", async () => {
  const calls: string[] = [];

  const workspace = createCampaignWorkspace(async (command) => {
    calls.push(command);

    return { status: "ok", value: { revision: "b".repeat(64) } };
  });

  const input = {
    workspace: v.parse(workspaceHandle, workspaceId),
    path: v.parse(notePath, sessionPath),
    base: v.parse(revision, "a".repeat(64)),
    steps: [
      { changes: [{ fromUtf16: 3, toUtf16: 4, insertLf: "\n", lineEndings: ["cr"] as const }] },
    ],
  };

  const invalid = await workspace.saveDraft({
    ...input,
    steps: [{ changes: [{ ...input.steps[0].changes[0], lineEndings: [] }] }],
  });

  expect(invalid).toBeFailure((error) => {
    expect(error.kind).toBe("invalid-request");
  });
  expect(calls).toEqual([]);
  expect(await workspace.saveDraft(input)).toBeSuccess((receipt) => {
    expect(receipt).toEqual({ revision: "b".repeat(64) });
  });
  expect(calls).toEqual(["save_draft"]);
});
