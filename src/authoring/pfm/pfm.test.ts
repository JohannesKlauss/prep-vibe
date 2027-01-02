import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { parsePfmSyntax } from "./pfm-syntax";
import { pfmMarker } from "./note-protection";
import {
  blockAnchor,
  projectPfm,
  resolveBlockAnchor,
  type NoteContext,
  type SourceRange,
} from "./pfm";

const context: NoteContext = {
  path: v.parse(notePath, "Notes/Host.md"),
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  },
};

const word = fc.string({
  unit: fc.constantFrom("a", "Ω", "漢", "e\u0301", "🧭"),
  minLength: 1,
});

it("returns only editable source between hidden metadata ranges", () => {
  fc.assert(
    fc.property(word, fc.array(word), (title, paragraphs) => {
      const prefix = `---\ntitle: "${title}"\n---\n${pfmMarker}\n`;
      const body = paragraphs.map((text) => `${text}\n`);
      const source = prefix + body.join("<!-- hidden -->\n") + "<!-- trailing -->";
      const { protection } = projectPfm(source, context);

      expect(protection.editableRanges().map((span) => sourceAt(source, span))).toEqual(body);
    }),
  );
});

it("resolves generated block anchors at the authored offsets", async () => {
  await Promise.resolve(
    fc.assert(
      fc.property(fc.uuid(), word, word, (id, prose, title) => {
        const anchor = v.parse(blockAnchor, id);
        const marker = `<!-- prep-vibe:block ${id} -->`;
        const before = `${prose}\n\n${marker}\n`;
        const section = `## ${title}`;
        const source = before + section;
        const { projection } = projectPfm(source, context);

        expect(resolveBlockAnchor(projection.passages, anchor)).toBeSuccess((result) =>
          expect(result).toBeSome((target) => {
            expect(target.kind).toBe("section");
            expect(target.range.fromUtf16).toBe(before.length);
            expect(sourceAt(source, target.range)).toBe(section);
          }),
        );
      }),
    ),
  );
});

it("keeps heading and task offsets aligned when the reader hides metadata", async () => {
  const task = fc.record({ text: word, checked: fc.boolean() });
  await Promise.resolve(
    fc.assert(
      fc.property(word, word, fc.array(task, { minLength: 1 }), (meta, title, tasks) => {
        const hidden = `---\ntitle: "${meta}"\n---\n${pfmMarker}\n<!-- ${meta} -->\n`;
        const heading = `# ${title}\n\n`;
        const lines = tasks.map(({ text, checked }) => `- [${checked ? "x" : " "}] ${text}`);
        const visible = heading + lines.join("\n");
        const source = hidden + visible;
        const document = projectPfm(source, context);
        const { content } = document.readProjection();

        expect(content.kind === "pfm" && content.safeSource.endsWith(visible)).toBe(true);
        expect(document.titleHeading?.content).toEqual({
          fromUtf16: hidden.length + 2,
          toUtf16: hidden.length + 2 + title.length,
        });
        const items = document.projection.blocks.filter((block) => block.kind === "list-item");
        expect(items).toHaveLength(tasks.length);

        let start = heading.length;

        for (const [index, item] of items.entries()) {
          const marker = hidden.length + start + 2;
          expect(item.task).toEqual({
            checked: tasks[index].checked,
            range: { fromUtf16: marker, toUtf16: marker + 3 },
          });
          start += lines[index].length + 1;
        }
      }),
    ),
  );
});

it("projects ATX headings only after an authored separator and keeps empty content at the caret", async () => {
  const headingLevel = fc.integer({ min: 1, max: 6 });
  const separator = fc.string({ unit: fc.constantFrom(" ", "\t"), minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(headingLevel, separator, word, (level, whitespace, title) => {
        const before = `${pfmMarker}\n\nSome prose.\n\n`;
        const marker = `${before}${"#".repeat(level)}`;
        const completed = marker + whitespace;
        const project = (source: string) => projectPfm(source, context).projection.blocks;

        expect(project(marker)).toEqual([]);
        expect(project(`${marker}<!-- concealed -->`)).toEqual([]);
        expect(project(completed)).toMatchObject([
          {
            kind: "heading",
            level,
            content: { fromUtf16: completed.length, toUtf16: completed.length },
          },
        ]);
        expect(project(completed + title)).toMatchObject([
          {
            kind: "heading",
            level,
            content: { fromUtf16: completed.length, toUtf16: completed.length + title.length },
          },
        ]);
      }),
    ),
  );
});

it("projects authored field labels and values within the directive body", async () => {
  await Promise.resolve(
    fc.assert(
      fc.property(word, word, word, (prefix, label, value) => {
        const before = `${prefix}\n\n`;
        const open = ":::InfoBox[Details]\n\n";
        const row = `- *${label}:* ${value}\n`;
        const source = `${before}${open}${row}\n:::`;
        const [directive] = projectPfm(source, context).projection.directives;
        expect.assert(
          directive?.value.kind === "info-box" && directive.value.reference.kind === "fields",
        );
        expect(directive.range).toEqual({ fromUtf16: before.length, toUtf16: source.length });
        const { rows } = directive.value.reference;
        expect(rows).toHaveLength(1);
        expect(sourceAt(source, rows[0].key)).toBe(label);
        expect(sourceAt(source, rows[0].value)).toBe(value);
      }),
    ),
  );
});

it("projects the authored range of an empty ordered marker", async () => {
  const separator = fc.string({ unit: fc.constantFrom(" ", "\t"), minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 999_999_999 }),
        fc.constantFrom(".", ")"),
        separator,
        word,
        (number, delimiter, whitespace, text) => {
          const before = `${pfmMarker}\n\n${number - 1}${delimiter} ${text}\n`;
          const marker = `${number}${delimiter}`;
          const draft = marker + whitespace;
          const source = before + draft;
          const project = (source: string) => projectPfm(source, context).projection;

          expect(project(source)).toMatchObject({
            draftOrderedMarkers: [{ fromUtf16: before.length, toUtf16: source.length }],
          });
          expect(project(source + text)).toMatchObject({ draftOrderedMarkers: [] });
          expect(project(before + marker)).toMatchObject({ draftOrderedMarkers: [] });
          expect(project(`${before}\\${draft}`)).toMatchObject({ draftOrderedMarkers: [] });
          expect(project(`${before}${draft}<!-- concealed -->`)).toMatchObject({
            draftOrderedMarkers: [],
          });
          expect(project(`\`\`\`md\n${draft}\n\`\`\`\n`)).toMatchObject({
            draftOrderedMarkers: [],
          });
        },
      ),
    ),
  );
});

function sourceAt(source: string, range: SourceRange) {
  return source.slice(range.fromUtf16, range.toUtf16);
}

it("rejects overlapping concealed spans before parsing and preserves UTF-16 offsets for valid spans", () => {
  fc.assert(
    fc.property(word, word, (secret, visible) => {
      const prefix = secret + "\n";
      const fromUtf16 = 0;
      const toUtf16 = prefix.length;
      const source = prefix + visible;

      expect(parsePfmSyntax(source, [{ fromUtf16, toUtf16 }])).toBeSuccess((tree) => {
        expect(tree.source).toBe(" ".repeat(secret.length) + "\n" + visible);
      });
      expect(
        parsePfmSyntax(source, [
          { fromUtf16, toUtf16 },
          { fromUtf16: toUtf16 - 1, toUtf16 },
        ]),
      ).toBeFailure((error) => expect(error.reason).toBe("invalid-concealed-ranges"));
    }),
  );
});
