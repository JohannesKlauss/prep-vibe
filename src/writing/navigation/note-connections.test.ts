import fc from "fast-check";
import * as v from "valibot";
import { expect, test } from "vitest";
import { projectPfm } from "../../authoring/pfm/pfm";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type Campaign,
} from "../../workspace/campaign-workspace";
import { connectionsForNote, linkedNotePaths } from "./note-connections";

const notes = ["Relay", "Log Book", "Station", "Unused", "Image", "Isolated"].map((title) => ({
  title,
  path: v.parse(notePath, `Notes/${title}.md`),
  properties: { type: "general" as const },
}));

const [relay, log, station, , , isolated] = notes;

const campaign: Campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes,
  pdfs: [],
  createDirectories: defaultCreateDirectories,
};

test("lists each connected note once per direction through rendered links", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 8 }), fc.boolean(), (repetitions, reciprocal) => {
      const source = [
        "[a log][log] ".repeat(repetitions),
        "[a passage](Log%20Book.md#entry)",
        "[here](#entry) [missing](Missing.md) [website](https://example.com/)",
        "![image](Image.md) `[literal](Unused.md)`",
        "",
        "[log]: Log%20Book.md",
        "[unused]: Unused.md",
      ].join("\n");

      const targets = new Map([
        [relay.path, linkedNotePaths(projectPfm(source, { campaign, path: relay.path }))],
        [
          log.path,
          linkedNotePaths(
            projectPfm(reciprocal ? "[relay](Relay.md)" : "", { campaign, path: log.path }),
          ),
        ],
        [
          station.path,
          linkedNotePaths(projectPfm("[relay](Relay.md)", { campaign, path: station.path })),
        ],
      ]);

      expect(connectionsForNote(notes, targets, relay.path)).toEqual({
        outgoing: [log],
        incoming: reciprocal ? [log, station] : [station],
      });
      expect(connectionsForNote(notes, targets, isolated.path)).toEqual({
        outgoing: [],
        incoming: [],
      });
    }),
  );
});
