import fc from "fast-check";
import { expect, it } from "vitest";
import * as v from "valibot";
import { embedSource } from "../../authoring/embeds/embed-content";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { summarizeLinkedNote } from "./note-link-summary";

const context = {
  path: v.parse(notePath, "Notes/Linked.md"),
  campaign: {
    notes: [],
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  },
};

function summarize(markdown: string) {
  return summarizeLinkedNote(embedSource(markdown, context), "Linked");
}

it("keeps NPC fields in display order and excludes them from the prose excerpt", () => {
  const prose = fc.stringMatching(/^[a-z]{1,20}( [a-z]{1,20}){0,3}$/);

  fc.assert(
    fc.property(fc.option(prose), fc.option(prose), prose, (role, wants, excerpt) => {
      const source = [
        "---\ntype: npc\n---",
        "# Relay *Custodian*",
        "## At a glance",
        `**Wants:** ${wants ? `*${wants}*` : ""}`,
        `**Role:** ${role ? `*${role}*` : ""}`,
        "## Notes",
        excerpt,
      ].join("\n\n");

      const fields = [];

      if (role) fields.push({ label: "Role", text: role });

      if (wants) fields.push({ label: "Wants", text: wants });

      expect(summarize(source)).toEqual({
        kind: "note",
        title: "Linked",
        noteType: "npc",
        fields,
        excerpt,
      });
    }),
  );
});

it("uses the room's first impression without repeating it as an excerpt", () => {
  expect(
    summarize(
      "---\ntype: room\n---\n\n# Relay Gallery\n\nA nearby antechamber.\n\n## First *impression*\n\nThe glass glows **red**.\n\n## Features\n\nAn access log.",
    ),
  ).toEqual({
    kind: "note",
    title: "Linked",
    noteType: "room",
    fields: [{ label: "First impression", text: "The glass glows red." }],
    excerpt: "",
  });
});

it("uses the first paragraph of a room's Read Aloud first impression", () => {
  expect(
    summarize(
      "---\ntype: room\n---\n\n:::ReadAloud[First impression]\n\nThe glass glows **red**.\n\nA bell rings.\n\n:::\n\n## Features\n\nAn access log.",
    ),
  ).toMatchObject({
    fields: [{ label: "First impression", text: "The glass glows red." }],
    excerpt: "",
  });
});

it("uses the available prose when a typed section is empty", () => {
  expect(
    summarize("---\ntype: room\n---\n\n## First impression\n\n## Features\n\nAn access log."),
  ).toEqual({
    kind: "note",
    title: "Linked",
    noteType: "room",
    fields: [],
    excerpt: "An access log.",
  });
});
