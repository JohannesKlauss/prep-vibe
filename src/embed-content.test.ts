import { Result } from "@praha/byethrow";
import { expect, it } from "vitest";
import * as v from "valibot";
import { notePath, workspaceHandle } from "./campaign-workspace";
import { embedSource, loadEmbed } from "./embed-content";
import { parseEmbedReference } from "./embed-reference";
import { blockAnchor, projectPfm, type NoteContext } from "./pfm";
import { serializeBlockAnchor } from "./pfm-blocks";

const note = { path: v.parse(notePath, "NPCs/The Custodian.md"), title: "The Custodian" };

const campaign = {
  notes: [{ ...note, properties: { type: "npc" as const } }],
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
};

const host: NoteContext = { campaign, path: v.parse(notePath, "Sessions/First.md") };
const source: NoteContext = { campaign, ...note };
const destination = "../NPCs/The%20Custodian.md";
const anchor = v.parse(blockAnchor, "6a92bca9-6395-46e7-9e1d-33212c6ebc23");
const marker = serializeBlockAnchor(anchor);
const summary = parseEmbedReference("Summary", { destination })!;
const passage = parseEmbedReference("Block", { destination, anchor })!;

function resolve(sourceMarkdown: string, reference = summary, trail: readonly string[] = []) {
  return loadEmbed(reference, host, trail, async () =>
    Result.succeed(embedSource(sourceMarkdown, source)),
  );
}

it("reads up to three plain-text prose paragraphs under At a glance", async () => {
  const text = [
    "---\ntype: npc\n---",
    "# The Custodian",
    "Opening paragraph outside the summary.",
    "## At a glance",
    "- Not a prose paragraph",
    "*Station caretaker*",
    "Holds the [archive key](<../Notes/Keys.md>).",
    "Remembers `ARCHIVE`.",
    "A fourth paragraph.",
    "## Background",
    "Other prose.",
  ].join("\n\n");

  await expect(resolve(text)).resolves.toEqual({
    kind: "summary",
    card: {
      title: "The Custodian",
      noteType: "npc",
      text: "Station caretaker · Holds the archive key. · Remembers ARCHIVE.",
    },
  });
});

it("falls back to the first prose or an empty-summary message", async () => {
  await expect(
    resolve("# The Custodian\n\nOpening paragraph.\n\n## At a glance\n\n- A list"),
  ).resolves.toMatchObject({
    card: { noteType: "general", text: "Opening paragraph." },
  });
  await expect(resolve("# The Custodian\n\n## At a glance\n\n- A list")).resolves.toMatchObject({
    card: { noteType: "general", text: "This note has no summary text yet." },
  });
});

it("shortens the excerpt without breaking Unicode characters", async () => {
  const result = await resolve("🛰".repeat(280));

  expect(result.kind).toBe("summary");

  if (result.kind === "summary") {
    expect(result.card.text).toBe("🛰".repeat(220) + "…");
  }
});

it("resolves current blocks and reports detached and duplicate anchors", async () => {
  await expect(
    resolve(`A new opening.\n\n${marker}\nAn updated clue.`, passage),
  ).resolves.toMatchObject({
    kind: "block",
    context: source,
  });
  await expect(resolve(`${marker}\n\nAnother paragraph.`, passage)).resolves.toMatchObject({
    kind: "unavailable",
    reason: "missing-block",
  });
  await expect(
    resolve(`${marker}\nOne passage.\n\n${marker}\nAnother passage.`, passage),
  ).resolves.toMatchObject({
    kind: "unavailable",
    reason: "ambiguous",
  });
});

it("rejects unsafe and unknown references before rendering", async () => {
  const markdown = [
    '::NoteEmbed[Summary](destination="https://other.invalid/file.md")',
    '::NoteEmbed[Summary](destination="../NPCs/The%20Custodian.md", unknown="yes")',
    '::NoteEmbed[Block](destination="../NPCs/The%20Custodian.md", anchor="invalid")',
  ].join("\n\n");

  expect(projectPfm(markdown, host).projection.directives).toEqual([]);

  const missing = parseEmbedReference("Summary", { destination: "../NPCs/Missing.md" })!;

  await expect(resolve("Outside the catalog", missing)).resolves.toMatchObject({
    kind: "unavailable",
    reason: "missing-note",
  });
});

it("stops a repeated target or a deeply nested chain before reading", async () => {
  await expect(resolve("", passage, [`${note.path}#${anchor}`])).resolves.toMatchObject({
    kind: "unavailable",
    reason: "cycle",
  });
  await expect(resolve("", passage, ["1", "2", "3", "4", "5"])).resolves.toMatchObject({
    kind: "unavailable",
    reason: "depth",
  });
});
