import { stageSourceChanges } from "../../drafts/source-edits";
import { EditorState } from "@codemirror/state";
import { Option } from "byenull";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type Campaign,
} from "../../workspace/campaign-workspace";
import { editorLineEndings, endingState } from "../../writing/editor/editor-line-endings";
import { notePropertiesFromSnapshot, withNoteProperties } from "../notes/note-properties";
import { noteRail } from "../rail/note-rail";
import { buildNoteHierarchy } from "./note-hierarchy";
import {
  planNoteParentChange,
  wouldRestoreParentCycle,
  type NoteParentChange,
} from "./note-parent";

const room = v.parse(notePath, "Deck Plans/Pressure Lock.md");
const location = v.parse(notePath, "Locations/Outer Relay.md");
const session = v.parse(notePath, "Sessions/Signal.md");

function planChange(markdownLf: string, campaign: Campaign, change: NoteParentChange) {
  return planNoteParentChange(
    { path: change.child, markdownLf },
    buildNoteHierarchy(campaign.notes),
    change,
  );
}

function campaignFor(markdownLf: string): Campaign {
  return {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    createDirectories: defaultCreateDirectories,
    notes: [
      {
        path: room,
        title: "Pressure Lock",
        properties: notePropertiesFromSnapshot({ markdownLf }),
      },
      { path: location, title: "Outer Relay", properties: { type: "location" } },
      { path: session, title: "Signal", properties: { type: "session" } },
    ],
  };
}

it("rejects moving a Location under itself or any descendant at arbitrary depth", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 40 }), fc.nat(), (depth, index) => {
      const doc = "---\ntype: location\n---\n";
      const campaign = campaignFor(doc);

      const chain = Array.from({ length: depth }, (_, level) => ({
        path: v.parse(notePath, `Deck Plans/Level${level}.md`),
        title: `Level ${level}`,
        properties: notePropertiesFromSnapshot({
          markdownLf: `---\ntype: location\nparent: ${level === 0 ? "Pressure%20Lock.md" : `Level${level - 1}.md`}\n---\n`,
        }),
      }));

      campaign.notes = [...campaign.notes, ...chain];

      const forbidden = [room, ...chain.map(({ path }) => path)];
      expect(
        planChange(doc, campaign, {
          child: room,
          parent: Option.some(forbidden[index % forbidden.length]),
        }),
      ).toBeFailure((error) => expect(error).toBe("would-cycle"));
      expect(planChange(doc, campaign, { child: room, parent: Option.some(location) })).toBeSuccess(
        ({ properties }) =>
          expect(properties).toEqual({ type: "location", parent: "../Locations/Outer%20Relay.md" }),
      );
    }),
  );
});

it("blocks a restored parent that now resolves to a descendant", () => {
  const campaign = campaignFor("---\ntype: location\n---\n");
  const descendant = v.parse(notePath, "Deck Plans/Re\u0301lay.md");

  const properties = { type: "location" as const, parent: "R%C3%A9lay.md" };

  expect(wouldRestoreParentCycle(campaign, room, properties)).toBe(false);

  campaign.notes = [
    ...campaign.notes,
    {
      path: descendant,
      title: "Relay",
      properties: { type: "location", parent: "Pressure%20Lock.md" },
    },
  ];

  expect(wouldRestoreParentCycle(campaign, room, properties)).toBe(true);
  expect(wouldRestoreParentCycle(campaign, room, { type: "location" })).toBe(false);
  expect(
    wouldRestoreParentCycle(campaign, room, {
      type: "location",
      parent: "../Locations/Outer%20Relay.md",
    }),
  ).toBe(false);
});

it("keeps history safe both before and after a closed parent edit is saved", () => {
  const campaign = campaignFor("---\ntype: location\n---\n");

  const restores = { type: "location" as const, parent: "../Locations/Outer%20Relay.md" };

  const pending = {
    path: location,
    workspace: campaign.workspace,
    properties: { type: "location" as const, parent: "../Deck%20Plans/Pressure%20Lock.md" },
  };

  expect(wouldRestoreParentCycle(campaign, room, restores)).toBe(false);
  expect(wouldRestoreParentCycle(campaign, room, restores, pending)).toBe(true);

  const persisted = withNoteProperties(campaign, pending.path, pending.properties);

  const pendingDetach = { ...pending, properties: { type: "location" as const } };

  expect(wouldRestoreParentCycle(persisted, room, restores, pendingDetach)).toBe(true);
});

it("adds a relative parent property and groups the existing path under its Location", () => {
  const doc = "---\ntype: room # 🔑\nkeep: true\n---\n# Pressure Lock\n\nTwo suits.\n";

  const state = EditorState.create({
    doc,
    extensions: editorLineEndings(["crlf", "cr", "crlf", "lf", "cr", "lf", "lf"]),
  });

  const result = planChange(doc, campaignFor(doc), {
    child: room,
    parent: Option.some(location),
  });

  expect(result).toBeSuccess(({ changes }) => {
    const next = state.update({ changes }).state;

    const closed = stageSourceChanges(
      { markdownLf: doc, lineEndings: state.field(endingState).endings },
      changes,
    );

    expect(closed).toMatchObject({
      markdownLf: next.sliceDoc(),
      lineEndings: next.field(endingState).endings,
      step: next.field(endingState).step,
    });
    expect(next.sliceDoc()).toBe(
      "---\ntype: room # 🔑\nkeep: true\nparent: ../Locations/Outer%20Relay.md\n---\n# Pressure Lock\n\nTwo suits.\n",
    );
    expect(next.field(endingState).endings).toEqual([
      "crlf",
      "cr",
      "crlf",
      "crlf",
      "lf",
      "cr",
      "lf",
      "lf",
    ]);
    const campaign = campaignFor(next.sliceDoc());
    expect(
      noteRail(campaign.notes).groups.map((group) => [
        group.label,
        group.rows.map(({ note, depth }) => [note.path, depth]),
      ]),
    ).toEqual([
      [
        "Locations",
        [
          [location, 0],
          [room, 1],
        ],
      ],
      ["Sessions", [[session, 0]]],
    ]);
  });
});

it("changes the parent value in place and detaches without losing adjacent properties", () => {
  const doc =
    "---\ntype: room\nparent: 'Missing.md' # old link\n# Keep this note\nkeep: true\n---\n# Pressure Lock\n";

  const state = EditorState.create({ doc });

  expect(
    planChange(doc, campaignFor(doc), { child: room, parent: Option.some(location) }),
  ).toBeSuccess(({ changes }) => {
    expect(state.update({ changes }).newDoc.toString()).toBe(
      "---\ntype: room\nparent: ../Locations/Outer%20Relay.md # old link\n# Keep this note\nkeep: true\n---\n# Pressure Lock\n",
    );
  });
  expect(planChange(doc, campaignFor(doc), { child: room, parent: Option.none() })).toBeSuccess(
    ({ changes }) => {
      expect(state.update({ changes }).newDoc.toString()).toBe(
        "---\ntype: room\n# Keep this note\nkeep: true\n---\n# Pressure Lock\n",
      );
    },
  );
});

it("leaves missing, non-Location, and malformed destinations in their Room folder", () => {
  for (const destination of [
    "../Locations/Missing.md",
    "../Sessions/Signal.md",
    "../Locations/Outer Relay.md",
  ]) {
    const campaign = campaignFor(`---\ntype: room\nparent: ${destination}\n---\n`);
    expect(buildNoteHierarchy(campaign.notes).referenceFor(room)).toEqual({
      kind: "unresolved",
      destination,
    });
    expect(noteRail(campaign.notes).groups[0]).toMatchObject({
      label: "Deck Plans",
      rows: [{ note: { path: room }, depth: 0 }],
    });
  }
});

it("rejects a stale source or a non-Location parent", () => {
  const doc = "---\ntype: room\n---\n";
  const campaign = campaignFor(doc);

  expect(
    planChange(doc, campaign, {
      child: room,
      parent: Option.some(session),
    }),
  ).toBeFailure((error) => expect(error).toBe("not-location"));
  expect(
    planChange("---\ntype: npc\n---\n", campaign, {
      child: room,
      parent: Option.some(location),
    }),
  ).toBeFailure((error) => expect(error).toBe("stale-source"));
});

it("quotes a relative destination that starts with a percent escape in YAML", () => {
  const doc = "---\ntype: room\n---\n# Pressure Lock\n";
  const state = EditorState.create({ doc });
  const door = v.parse(notePath, "Deck Plans/🚪.md");
  const campaign = campaignFor(doc);

  campaign.notes = [
    ...campaign.notes,
    { path: door, title: "Door", properties: { type: "location" } },
  ];

  expect(planChange(doc, campaign, { child: room, parent: Option.some(door) })).toBeSuccess(
    ({ changes }) => {
      expect(state.update({ changes }).newDoc.toString()).toBe(
        '---\ntype: room\nparent: "%F0%9F%9A%AA.md"\n---\n# Pressure Lock\n',
      );
    },
  );
});

it("keeps a shared YAML anchor intact when another property refers to the current parent", () => {
  const doc = "---\ntype: room\nparent: &old Missing.md\nother: *old\n---\n# Pressure Lock\n";
  const campaign = campaignFor(doc);

  for (const parent of [Option.some(location), Option.none()]) {
    expect(planChange(doc, campaign, { child: room, parent })).toBeFailure((error) =>
      expect(error).toBe("metadata-unavailable"),
    );
  }
});

it("resolves a percent-encoded leading space in a Location's existing path", () => {
  const doc = "---\ntype: room\nparent: '%20Outer%20Relay.md'\n---\n";
  const campaign = campaignFor(doc);
  const relay = v.parse(notePath, "Deck Plans/ Outer Relay.md");
  campaign.notes = [
    ...campaign.notes,
    { path: relay, title: "Outer Relay", properties: { type: "location" } },
  ];

  expect(buildNoteHierarchy(campaign.notes).referenceFor(room)).toMatchObject({
    kind: "location",
    path: relay,
  });
});

it.each([
  {
    description: "a malformed parent while keeping the next property",
    doc: "---\ntype: room\nparent:\n  - missing.md\nkeep: true\n---\n# Pressure Lock\n",
    expected:
      "---\ntype: room\nparent: ../Locations/Outer%20Relay.md\nkeep: true\n---\n# Pressure Lock\n",
  },
  {
    description: "a folded parent while keeping its comment",
    doc: "---\ntype: room\nparent: >- # planned route\n  Missing.md\nkeep: true\n---\n",
    expected:
      "---\ntype: room\nparent: ../Locations/Outer%20Relay.md # planned route\nkeep: true\n---\n",
  },
])("replaces $description", ({ doc, expected }) => {
  const state = EditorState.create({ doc });

  expect(
    planChange(doc, campaignFor(doc), { child: room, parent: Option.some(location) }),
  ).toBeSuccess(({ changes }) => {
    expect(state.update({ changes }).newDoc.toString()).toBe(expected);
  });
});

it("keeps the original source after assigning and then detaching a Room", async () => {
  const text = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301") });

  await Promise.resolve(
    fc.assert(
      fc.property(text, text, (description, place) => {
        const doc = `---\ntype: room\n# Keep ${description}\nlocked: true\n---\n\n# Pressure Lock\n`;

        const source = {
          markdownLf: doc,
          lineEndings: Array.from(doc.matchAll(/\n/g), () => "crlf" as const),
        };

        const parent = v.parse(notePath, `Deck Plans/🚪 ${place}.md`);
        const campaign = campaignFor(doc);

        campaign.notes = [
          ...campaign.notes,
          { path: parent, title: "Door", properties: { type: "location" } },
        ];

        const attached = planChange(doc, campaign, {
          child: room,
          parent: Option.some(parent),
        });

        expect(attached).toBeSuccess(({ changes }) => {
          const next = stageSourceChanges(source, changes);
          const updated = campaignFor(next.markdownLf);
          updated.notes = [updated.notes[0], ...campaign.notes.slice(1)];

          expect(buildNoteHierarchy(updated.notes).referenceFor(room)).toMatchObject({
            kind: "location",
            path: parent,
          });

          const detached = planChange(next.markdownLf, updated, {
            child: room,
            parent: Option.none(),
          });

          expect(detached).toBeSuccess(({ changes }) => {
            expect(stageSourceChanges(next, changes)).toMatchObject(source);
          });
        });
      }),
    ),
  );
});
