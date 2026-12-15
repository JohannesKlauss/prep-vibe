import fc from "fast-check";
import * as v from "valibot";
import { test, expect } from "vitest";
import { blockAnchor, projectPfm, resolveBlockAnchor } from "../../authoring/pfm/pfm";
import { notePropertiesFromSnapshot } from "../notes/note-properties";
import { applySourceEditStep, persistedText } from "../../drafts/source-edits";
import {
  imageAssetName,
  notePath,
  defaultCreateDirectories,
  revision,
  workspaceHandle,
  type NotePath,
  type Snapshot,
} from "../../workspace/campaign-workspace";
import { formatImageDestination, parseImageDestination } from "../images/image-destination";
import { planReferenceRewrites } from "./reference-rewrites";

const base = v.parse(revision, "a".repeat(64));
const anchor = "e61ac0d2-8b78-4fe6-8a11-38d81dca588b";
const location = "---\ntype: location\n---\n\n";
const anchoredBody = `<!-- prep-vibe:block ${anchor} -->\n# Authored H1\n\nOld body.\n`;

function saved(path: NotePath, markdownLf: string, ending: "lf" | "crlf" | "cr" = "lf"): Snapshot {
  return {
    path,
    revision: base,
    markdownLf,
    lineEndings: Array.from({ length: markdownLf.split("\n").length - 1 }, () => ending),
    hasBom: true,
  };
}

const forms = fc.constantFrom(
  (dest: string) => `[Label](<${dest}#turn> "old title")`,
  (dest: string) => `[First][Shared] then [Second][Shared]\n\n[Shared]: ${dest}#turn "old title"`,
  (dest: string) => `<NoteEmbed destination="${dest}" />`,
  (dest: string) => `<NoteEmbed destination="${dest}" anchor="${anchor}" />`,
  (dest: string) => `<NpcStatBlock label="Old.md" note='${dest}#turn' />`,
  (dest: string) => `::NpcStatBlock[Old.md](note=${dest})`,
  (dest: string) => `::NoteEmbed[Block](destination='${dest}', anchor="${anchor}")`,
  (dest: string) => `---\ntype: room\nparent: '${dest}' # keep this comment\n---\n\nRoom prose`,
);

test("retargets saved reference forms while preserving all other bytes", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("Archive", "Notes/Campaign"),
      fc.boolean(),
      fc.constantFrom("Étage", "E\u0301tage", "ÉTAGE", "Gate #2 (west)"),
      fc.constantFrom("lf", "crlf", "cr"),
      forms,
      (folder, nested, title, ending, render) => {
        const from = v.parse(notePath, `${folder}/Old.md`);
        const to = v.parse(notePath, `${folder}/${title}.md`);
        const path = v.parse(notePath, `${folder}/${nested ? "Sources/" : ""}Closed.md`);
        const prefix = nested ? "../" : "";
        const body = "\n\n😀 Keep `Old.md` exactly.\n";
        const source = saved(path, render(`${prefix}Old.md`) + body, ending);
        const target = saved(from, location + anchoredBody, ending);

        const expectedDestination =
          prefix + encodeURIComponent(title).replaceAll("(", "%28").replaceAll(")", "%29") + ".md";

        const expected = saved(path, render(expectedDestination) + body, ending);

        const result = planReferenceRewrites({ from, to }, [source, target]);

        expect(result).toBeSuccess((rewrites) => {
          expect(rewrites).toHaveLength(1);
          const [rewrite] = rewrites;
          expect(rewrite.source).toBe(path);
          expect(rewrite.base).toBe(base);
          const updated = applySourceEditStep(source, rewrite.edit);
          expect(updated && persistedText(updated)).toBe(persistedText(expected));
        });
      },
    ),
  );
});

test("redirects a block embed to the same anchored section in the renamed note", () => {
  const from = v.parse(notePath, "Campaign/Old.md");
  const to = v.parse(notePath, "Campaign/New.md");
  const path = v.parse(notePath, "Sessions/Brief.md");
  const target = saved(from, location + anchoredBody);
  const source = saved(path, `<NoteEmbed anchor="${anchor}" destination="../Campaign/Old.md" />`);

  const rename = planReferenceRewrites({ from, to }, [source, target]);

  expect(rename).toBeSuccess(([rewrite]) => {
    const updated = applySourceEditStep(source, rewrite.edit);

    const campaign = {
      workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
      pdfs: [],
      createDirectories: defaultCreateDirectories,
      notes: [{ path: to, title: "New", properties: notePropertiesFromSnapshot(target) }],
    };

    const host = projectPfm(updated?.markdownLf ?? "", { path, campaign });
    const document = projectPfm(target.markdownLf, { path: to, campaign });

    expect(host.referencesTo(to)).toBeSuccess(({ embeds }) => expect(embeds).toHaveLength(1));
    expect(
      resolveBlockAnchor(document.projection.passages, v.parse(blockAnchor, anchor)),
    ).toBeSuccess((section) => expect(section).toMatchObject({ value: { kind: "section" } }));
  });
});

test("preserves a folded Room parent field and its comment", () => {
  const from = v.parse(notePath, "Old.md");
  const to = v.parse(notePath, "Étage.md");
  const path = v.parse(notePath, "Room.md");
  const source = saved(path, "---\ntype: room\nparent: >- # Keep\n  Old.md\n\n---\n", "crlf");

  const rename = planReferenceRewrites({ from, to }, [source, saved(from, location)]);

  expect(rename).toBeSuccess(([rewrite]) => {
    const expected = saved(path, source.markdownLf.replace("Old.md", "%C3%89tage.md"), "crlf");
    const updated = applySourceEditStep(source, rewrite.edit);

    expect(updated && persistedText(updated)).toBe(persistedText(expected));
  });
});

test.each(["location", "faction"])(
  "rewrites a saved %s parent reference even when it forms a cycle",
  (type) => {
    const from = v.parse(notePath, "Notes/Old.md");
    const to = v.parse(notePath, "Notes/New.md");
    const parent = saved(from, `---\ntype: ${type}\nparent: Child.md\n---\n`);

    const child = saved(
      v.parse(notePath, "Notes/Child.md"),
      `---\ntype: ${type}\nparent: Old.md # keep\n---\n`,
    );

    expect(planReferenceRewrites({ from, to }, [child, parent])).toBeSuccess((rewrites) => {
      expect(rewrites.map(({ source }) => source)).toEqual([child.path]);
      expect(applySourceEditStep(child, rewrites[0].edit)?.markdownLf).toBe(
        `---\ntype: ${type}\nparent: New.md # keep\n---\n`,
      );
    });
  },
);

test("changes explicit self-links while preserving fragment-only self-links", () => {
  const from = v.parse(notePath, "Notes/Old(Title).md");
  const to = v.parse(notePath, "Notes/New.md");
  const body = "[Jump](Old\\(Title\\).md\\#reunion) and [Stay](#reunion).\n";
  const source = saved(from, body);
  const result = planReferenceRewrites({ from, to }, [source]);

  expect(result).toBeSuccess((rewrites) => {
    expect(rewrites).toHaveLength(1);
    expect(applySourceEditStep(source, rewrites[0].edit)?.markdownLf).toBe(
      "[Jump](New.md\\#reunion) and [Stay](#reunion).\n",
    );
  });
});

test.each([String.raw`"#say\"hi"`, String.raw`'#say\'hi'`])(
  "preserves the escaped quote in a directive fragment %s",
  (fragment) => {
    const from = v.parse(notePath, "Old.md");
    const to = v.parse(notePath, "New.md");
    const path = v.parse(notePath, "Encounter.md");

    const wrapped = (filename: string) =>
      `::NpcStatBlock[Old.md](note=${fragment[0]}${filename}${fragment.slice(1)})\n\nOld.md\n`;

    const source = saved(path, wrapped("Old.md"), "crlf");
    const expected = saved(path, wrapped("New.md"), "crlf");

    const rename = planReferenceRewrites({ from, to }, [source, saved(from, "# NPC\n")]);

    expect(rename).toBeSuccess(([rewrite]) => {
      const updated = applySourceEditStep(source, rewrite.edit);

      expect(updated && persistedText(updated)).toBe(persistedText(expected));
    });
  },
);

test("rejects rewriting a Room parent shared by a YAML alias", () => {
  const from = v.parse(notePath, "Old.md");
  const to = v.parse(notePath, "New.md");

  const source = saved(
    v.parse(notePath, "Room.md"),
    "---\ntype: room\nparent: &link Old.md\nother: *link\n---\n",
  );

  const result = planReferenceRewrites({ from, to }, [saved(from, location), source]);

  expect(result).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "conflict", path: source.path }),
  );
});

test("renames image destinations in the owning note and preserves the asset filename", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("Gallery #2", "Étage (east)", "[Relay]!", "relay"),
      fc.constantFrom("Rooms", "Notes/Campaign"),
      fc.constantFrom("png", "jpg", "gif", "webp"),
      fc.constantFrom("lf", "crlf", "cr"),
      (title, folder, ext, ending) => {
        const from = v.parse(notePath, `${folder}/Relay.md`);
        const to = v.parse(notePath, `${folder}/${title}.md`);
        const file = v.parse(imageAssetName, `${"a".repeat(64)}.${ext}`);
        const destination = `Relay.assets/${file}`;

        const markdown = (src: string) =>
          `![Inline](<${src}> "caption") and ![Shared][ref]. [Download][ref]

[ref]: <${src}> "label"
`;

        const untouched = `
![Remote](https://example.com/image.png) ![Other](Other.assets/${file})
\`![Example](${destination})\`
`;

        const owner = saved(from, markdown(destination) + untouched, ending);
        const other = saved(v.parse(notePath, `${folder}/Other.md`), markdown(destination), ending);

        expect(planReferenceRewrites({ from, to }, [owner, other])).toBeSuccess((rewrites) => {
          expect(rewrites.map(({ source }) => source)).toEqual([from]);
          const updated = applySourceEditStep(owner, rewrites[0].edit);
          const newDestination = formatImageDestination({ note: to, file });

          expect(updated?.markdownLf).toBe(markdown(newDestination) + untouched);
          expect(updated?.lineEndings).toEqual(owner.lineEndings);
          expect(parseImageDestination(to, newDestination)).toEqual({ note: to, file });
          expect(parseImageDestination(from, newDestination)).toBeUndefined();
        });
      },
    ),
  );
});
