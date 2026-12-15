import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { projectPfm, type NoteContext, type SourceRange } from "./pfm";
import { relativeNoteDestination } from "../note-links/note-destination";
import { serializePfmInline, serializePfmLink } from "./pfm-serialization";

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

const literalLabel = fc
  .string({
    unit: fc.constantFrom("z", "🧭", "e\u0301", " ", "[", "]", "\\", "*", "_", "`", "&amp;"),
  })
  .map((text) => `a${text}z`);

it.each([
  { runs: [1, 3, 5], delimiter: "double" },
  { runs: [2, 3, 5], delimiter: "single" },
])(
  "round-trips inline code representable with a $delimiter backtick delimiter",
  async ({ runs }) => {
    const pieces = fc.tuple(fc.constantFrom(...runs), word);
    await Promise.resolve(
      fc.assert(
        fc.property(word, fc.array(pieces, { minLength: 1 }), (head, tail) => {
          const code = head + tail.map(([count, text]) => "`".repeat(count) + text).join("");
          const prefix = "Lead 🧭 ";
          const snippet = serializePfmInline("inline-code", code);
          const source = `${prefix}${snippet.source} end.`;

          const [span] = projectPfm(source, context).projection.inline;

          expect(span).toMatchObject({
            kind: "code",
            range: { fromUtf16: prefix.length, toUtf16: prefix.length + snippet.source.length },
          });
          expect(sourceAt(source, span.content)).toBe(code);
        }),
      ),
    );
  },
);

it("preserves text when both inline code delimiters occur in the content", async () => {
  await Promise.resolve(
    fc.assert(
      fc.property(word, word, word, (first, second, third) => {
        const text = first + "`" + second + "``" + third;
        const snippet = serializePfmInline("inline-code", text);
        const { projection } = projectPfm(snippet.source, context);

        expect(projection.failed).toBe(false);
        expect(projection.inline).toEqual([]);
        expect(unescapedText(snippet.source, snippet.content, projection.escapes)).toBe(text);
      }),
    ),
  );
});

it.each(["strong", "emphasis"] as const)("projects %s around Unicode text", async (kind) => {
  const neighbor = fc.constantFrom("", "a", "🧭", "漢", ".");
  await Promise.resolve(
    fc.assert(
      fc.property(word, neighbor, neighbor, (text, before, after) => {
        const prefix = `Lead 🧭 ${before}`;
        const snippet = serializePfmInline(kind, text, "text", { before, after });
        const source = prefix + snippet.source + after;
        const { projection } = projectPfm(source, context);

        const expectedContent = {
          fromUtf16: prefix.length + snippet.content.fromUtf16,
          toUtf16: prefix.length + snippet.content.toUtf16,
        };

        expect(projection.inline).toMatchObject([{ kind, content: expectedContent }]);
        expect(sourceAt(source, expectedContent)).toBe(text);
      }),
    ),
  );
});

it("projects literal link labels and resolves percent-encoded campaign paths", async () => {
  await Promise.resolve(
    fc.assert(
      fc.property(literalLabel, word, (label, title) => {
        const path = v.parse(notePath, `Places/${title} (upper).md`);

        const campaign = {
          ...context.campaign,
          notes: [{ path, title, properties: { type: "general" as const } }],
        };

        const destination = relativeNoteDestination(context.path, path);
        const prefix = "Lead 🧭 ";
        const snippet = serializePfmLink(label, destination);
        const source = `${prefix}${snippet.source} end.`;
        const { projection } = projectPfm(source, { ...context, campaign });
        const from = prefix.length + snippet.content.fromUtf16;
        const to = prefix.length + snippet.content.toUtf16;

        expect(projection.inline).toMatchObject([
          {
            kind: "link",
            content: { fromUtf16: from, toUtf16: to },
            target: { kind: "campaign-note", path, fragment: "" },
          },
        ]);
        expect(unescapedText(source, projection.inline[0].content, projection.escapes)).toBe(label);
      }),
    ),
  );
});

function sourceAt(source: string, range: SourceRange) {
  return source.slice(range.fromUtf16, range.toUtf16);
}

function unescapedText(source: string, content: SourceRange, escapes: readonly SourceRange[]) {
  const starts = new Set(escapes.map((range) => range.fromUtf16));

  const authored = sourceAt(source, content);

  return authored
    .split("")
    .filter((_, index) => !starts.has(content.fromUtf16 + index))
    .join("");
}
