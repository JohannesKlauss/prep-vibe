import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { createCampaignWorkspace } from "./tauri-workspace";
import { deleteOperationId, deletionId } from "./note-deletion-contract";
import { notePropertiesFromSnapshot } from "./note-properties";
import {
  chooseCampaign,
  defaultCreateDirectories,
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
  createDirectories: { ...defaultCreateDirectories, room: "rooms" },
  notes: [
    { path: sessionPath, title: "Signal at Glass Station", yamlFrontmatterLf: "type: session\n" },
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
    expect(campaign.createDirectories.room).toBe("rooms");
    expect(groupNotes(campaign.notes).map((group) => group.label)).toEqual([
      "Campaign",
      "Notes",
      "Notes/Archive",
      "Sessions",
    ]);
    const session = campaign.notes.find((note) => note.path === sessionPath);
    expect.assert(session, "Expected the session note in the restored campaign");
    expect(session).toEqual({
      path: sessionPath,
      title: "Signal at Glass Station",
      properties: { type: "session" },
    });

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

  it.each([
    ["untyped", undefined, "", "general"],
    ["explicit General", "type: general\n", "---\ntype: general\n---\n", "general"],
    ["NPC with unrelated fields", "type: 'npc' # cast\ntags: [glass]\n", undefined, "npc"],
    ["Room", "type: room\n", undefined, "room"],
    ["Location", 'type: "location"\n', undefined, "location"],
    ["Item", "type: item\n", undefined, "item"],
    ["Faction", "type: faction\n", undefined, "faction"],
    ["unknown type", "type: encounter\n", undefined, "general"],
    ["duplicate type", 'type: npc\n"type": room\n', undefined, "general"],
    ["malformed YAML", "type: [npc\n", undefined, "general"],
    [
      "Unicode separators within YAML",
      'description: "Text\u2028---\u2028more"\ntype: npc\n',
      undefined,
      "npc",
    ],
    ["non-string type", "type: [npc]\n", undefined, "general"],
    ["nested type", "details:\n  type: npc\n", undefined, "general"],
    ["TOML", undefined, '+++\ntype = "npc"\n+++\n', "general"],
  ] as const)(
    "reads %s consistently from the catalog and loaded note",
    async (_, yaml, header, type) => {
      const markdownLf = (header ?? `---\n${yaml}---\n`) + "# Signal\n";

      const loaded = {
        ...snapshot,
        markdownLf,
        lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf"),
      };

      const entry = {
        path: sessionPath,
        title: "Signal",
        yamlFrontmatterLf: yaml,
      };

      const workspace = createCampaignWorkspace(async (command) =>
        command === "open_last"
          ? { status: "ok", value: { ...catalog, notes: [entry] } }
          : { status: "ok", value: { kind: "ready", snapshot: loaded } },
      );

      const campaign = await restoreRememberedCampaign(workspace);
      const [note] = campaign.notes;
      expect(note.properties.type).toBe(type);

      expect(await selectNote(workspace, campaign, note.path)).toBeSuccess((value) => {
        expect.assert(value.kind === "ready");
        expect(notePropertiesFromSnapshot(value.snapshot)).toEqual(note.properties);
      });
    },
  );

  it.each([
    { path: "/outside.md" },
    { yamlFrontmatterLf: null },
    { yamlFrontmatterLf: "type: npc\r\n" },
    { type: "npc" },
  ])("rejects invalid IPC catalog entry fields %j", async (fields) => {
    const workspace = createCampaignWorkspace(async () => ({
      status: "ok",
      value: { ...catalog, notes: [{ path: sessionPath, title: "Signal", ...fields }] },
    }));

    expect(await restoreLastCampaign(workspace)).toBeFailure((error) => {
      expect(error.kind).toBe("invalid-request");
    });
  });

  it.each([
    undefined,
    { ...defaultCreateDirectories, room: "../Rooms" },
    { ...defaultCreateDirectories, npc: "Rooms" },
    { ...defaultCreateDirectories, custom: "Custom" },
  ])("rejects an invalid create directory mapping %j", async (createDirectories) => {
    const workspace = createCampaignWorkspace(async () => ({
      status: "ok",
      value: { ...catalog, createDirectories },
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

it("rejects invalid deletion rewrites and an invalid mutation receipt", async () => {
  const operation = "b9e40505-7eff-4d35-a71f-cc4ca9079aea";
  const path = v.parse(notePath, sessionPath);
  const noted = { path, revision: v.parse(revision, snapshot.revision) };

  const request = {
    workspace: v.parse(workspaceHandle, workspaceId),
    operationId: v.parse(deleteOperationId, operation),
    target: path,
    observed: [noted],
    rewrites: [],
  };

  const calls: string[] = [];

  const workspace = createCampaignWorkspace(async (command) => {
    calls.push(command);

    return {
      status: "ok",
      value: { deletionId: operation, target: path, rewrites: [{ snapshot, inverse: [] }] },
    };
  });

  expect(
    await workspace.deleteNote({ ...request, rewrites: [{ base: noted, changes: [] }] }),
  ).toBeFailure((error) => expect(error.kind).toBe("invalid-request"));
  expect(calls).toEqual([]);

  expect(await workspace.deleteNote(request)).toBeFailure((error) =>
    expect(error.kind).toBe("recovery-incomplete"),
  );
  expect(calls).toEqual(["delete_note"]);
});

it("reports an unconfirmed Restore with the affected paths", async () => {
  const operation = "b9e40505-7eff-4d35-a71f-cc4ca9079aea";
  const path = v.parse(notePath, sessionPath);

  const workspace = createCampaignWorkspace(async () => {
    throw new Error("Response lost after the native command");
  });

  expect(
    await workspace.restoreNote({
      workspace: v.parse(workspaceHandle, workspaceId),
      operationId: v.parse(deleteOperationId, operation),
      deletionId: v.parse(deletionId, operation),
      rewrites: [
        {
          base: { path, revision: v.parse(revision, snapshot.revision) },
          changes: [{ fromUtf16: 0, toUtf16: 0, insertLf: "Link", lineEndings: [] }],
        },
      ],
    }),
  ).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "recovery-incomplete", paths: [path] }),
  );
});
