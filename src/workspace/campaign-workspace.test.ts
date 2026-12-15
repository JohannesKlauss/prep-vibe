import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { createCampaignWorkspace } from "./tauri-workspace";
import { deleteOperationId } from "../campaign/deletion/note-deletion-contract";
import { notePropertiesFromSnapshot } from "../campaign/notes/note-properties";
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
  pdfs: [{ name: "Docking Log.PDF" }],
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

async function restoreRememberedCampaign(workspace: ReturnType<typeof createCampaignWorkspace>) {
  const restored = await restoreLastCampaign(workspace);

  if (Result.isFailure(restored) || Option.isNone(restored.value)) {
    throw new Error("Expected a remembered campaign");
  }

  return restored.value.value;
}

describe("campaign workspace", () => {
  it("restores a relative catalog with its configured create directories", async () => {
    const workspace = createCampaignWorkspace(async () => ({ status: "ok", value: catalog }));

    const campaign = await restoreRememberedCampaign(workspace);

    expect(campaign).toMatchObject({
      key: catalog.key,
      createDirectories: { room: "rooms" },
      pdfs: catalog.pdfs,
      notes: expect.arrayContaining([
        {
          path: sessionPath,
          title: "Signal at Glass Station",
          properties: { type: "session" },
        },
      ]),
    });
  });

  it("groups notes by their relative folder", () => {
    const notes = catalog.notes.map(({ path, title }) => ({
      path: v.parse(notePath, path),
      title,
    }));

    const groups = groupNotes(notes);

    expect(groups.map(({ label, notes }) => [label, notes.map(({ path }) => path)])).toEqual([
      ["Campaign", ["Welcome.md"]],
      ["Notes", ["Notes/Portability.md"]],
      ["Notes/Archive", ["Notes/Archive/Hints.md"]],
      ["Sessions", [sessionPath]],
    ]);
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

it("rejects deletion rewrites on both sides of the target-only Delete command", async () => {
  const operation = "b9e40505-7eff-4d35-a71f-cc4ca9079aea";
  const path = v.parse(notePath, sessionPath);
  const noted = { path, revision: v.parse(revision, snapshot.revision) };

  const request = {
    workspace: v.parse(workspaceHandle, workspaceId),
    operationId: v.parse(deleteOperationId, operation),
    target: path,
    observed: [noted],
    rewrites: [] as const,
  };

  const calls: string[] = [];

  const workspace = createCampaignWorkspace(async (command) => {
    calls.push(command);

    return {
      status: "ok",
      value: { deletionId: operation, target: path, rewrites: [{ snapshot, inverse: [] }] },
    };
  });

  // SAFETY: deliberately send a nonempty rewrite batch to test runtime validation.
  expect(
    await workspace.deleteNote({ ...request, rewrites: [{ base: noted, changes: [] }] as never }),
  ).toBeFailure((error) => expect(error.kind).toBe("invalid-request"));
  expect(calls).toEqual([]);

  expect(await workspace.deleteNote(request)).toBeFailure((error) =>
    expect(error.kind).toBe("recovery-incomplete"),
  );
  expect(calls).toEqual(["delete_note"]);
});
