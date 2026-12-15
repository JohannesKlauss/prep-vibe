import fc from "fast-check";
import { expect, it } from "vitest";

import { notePropertiesFromSnapshot, noteType } from "./note-properties";
import frontmatter from "../../../test/fixtures/frontmatter.json";
import { projectPfm } from "../../authoring/pfm/pfm";
import { textInRange } from "../../authoring/pfm/pfm-text";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import * as v from "valibot";

function titleOf(markdown: string) {
  const document = projectPfm(markdown, {
    campaign: {
      workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
      notes: [],
      pdfs: [],
      createDirectories: defaultCreateDirectories,
    },
    path: v.parse(notePath, "Fixture.md"),
  });

  if (document.titleHeading)
    return textInRange(document.readPassages(), document.titleHeading.range);
}

it.each(frontmatter)("reads $name consistently with the campaign catalog", ({ source, title }) => {
  expect(titleOf(source)).toBe(title ?? undefined);
});

it("reads an authored parent for Rooms, Locations, and Factions in the catalog", () => {
  fc.assert(
    fc.property(fc.constantFrom(...noteType.options), fc.string(), (type, parent) => {
      const markdownLf = `---\ntype: ${type}\nparent: ${JSON.stringify(parent)}\n---\n`;
      expect(notePropertiesFromSnapshot({ markdownLf })).toEqual(
        type === "room" || type === "location" || type === "faction" ? { type, parent } : { type },
      );
    }),
  );
});
