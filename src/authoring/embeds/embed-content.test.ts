import { Result } from "@praha/byethrow";
import fc from "fast-check";
import { expect, it } from "vitest";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { embedPassages, embedSource, loadEmbed } from "./embed-content";
import { noteStarter } from "../../campaign/creation/note-starter";
import { parseEmbedReference } from "./embed-reference";
import { blockAnchor, projectPfm, type NoteContext } from "../pfm/pfm";
import { serializeBlockAnchor } from "../blocks/pfm-blocks";

const note = { path: v.parse(notePath, "NPCs/The Custodian.md"), title: "The Custodian" };

const campaign = {
  notes: [{ ...note, properties: { type: "npc" as const } }],
  pdfs: [],
  createDirectories: defaultCreateDirectories,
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

it("uses the catalog title and preserves reference-style links from the source note", async () => {
  const markdown = `[keys]: <../Notes/Keys.md>\n\n# Updated Custodian\n\n${marker}\nHolds the [archive key][keys].`;

  const linkedNote = {
    path: v.parse(notePath, "Notes/Keys.md"),
    title: "Keys",
    properties: { type: "general" as const },
  };

  const catalog = { ...campaign, notes: [...campaign.notes, linkedNote] };
  const context = { ...source, campaign: catalog };
  const read = async () => Result.succeed(embedSource(markdown, context));

  await expect(loadEmbed(summary, { ...host, campaign: catalog }, [], read)).resolves.toMatchObject(
    {
      card: { title: "The Custodian", text: "Holds the archive key." },
    },
  );
  const result = await loadEmbed(passage, { ...host, campaign: catalog }, [], read);

  expect(result.kind).toBe("block");

  if (result.kind === "block") {
    expect(result.document.projection.inline).toContainEqual(
      expect.objectContaining({
        kind: "link",
        target: { kind: "campaign-note", path: linkedNote.path, fragment: "" },
      }),
    );
  }
});

it("offers every starter section as an embed target", () => {
  const starter = embedSource(noteStarter("session").initialMarkdownLf, source);

  expect(embedPassages(starter).map(({ label }) => label)).toEqual([
    "Recap",
    "Scenes",
    "Open threads",
  ]);
});

it("rejects unsafe and unknown references before rendering", async () => {
  const markdown = [
    '<NoteEmbed destination="https://other.invalid/file.md" />',
    '<NoteEmbed destination="/NPCs/The%20Custodian.md" />',
    '<NoteEmbed destination="../NPCs/The%20Custodian.md" unknown="yes" />',
    '<NoteEmbed destination="../NPCs/The%20Custodian.md" anchor="invalid" />',
  ].join("\n\n");

  expect(projectPfm(markdown, host).projection.directives).toEqual([]);

  const missing = parseEmbedReference("Summary", { destination: "../NPCs/Missing.md" })!;

  await expect(resolve("Outside the catalog", missing)).resolves.toMatchObject({
    kind: "unavailable",
    reason: "missing-note",
  });
});

it("rejects cycles and depth overflow before reading the source, with cycles taking precedence", async () => {
  const unrelated = fc.array(
    fc.string().map((entry) => "other:" + entry),
    { maxLength: 10 },
  );

  await fc.assert(
    fc.asyncProperty(unrelated, fc.boolean(), fc.boolean(), async (ancestors, repeats, isBlock) => {
      const identity = isBlock ? `${note.path}#${anchor}` : note.path;
      const trail = repeats ? [...ancestors, identity] : ancestors;
      let reads = 0;

      const content = await loadEmbed(isBlock ? passage : summary, host, trail, async () => {
        reads += 1;

        return Result.fail("read-failed");
      });

      const reason = repeats ? "cycle" : trail.length >= 5 ? "depth" : "read-failed";
      expect(content).toEqual({ kind: "unavailable", reason, title: note.title });
      expect(reads).toBe(reason === "read-failed" ? 1 : 0);
    }),
  );
});

it("keeps the first 220 Unicode code points when shortening a single long word", async () => {
  const unit = fc.constantFrom("a", "🛰", "🧭", "船", "Ω");

  await fc.assert(
    fc.asyncProperty(
      fc.array(unit, { minLength: 220, maxLength: 220 }),
      unit,
      async (prefix, tail) => {
        const visible = prefix.join("");

        const summary = await resolve(visible + tail);

        expect(summary).toMatchObject({ kind: "summary", card: { text: `${visible}…` } });
      },
    ),
  );
});
