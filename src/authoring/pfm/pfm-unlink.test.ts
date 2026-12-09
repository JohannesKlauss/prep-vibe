import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type NotePath,
  type RangeEdit,
} from "../../workspace/campaign-workspace";
import { projectPfm } from "./pfm";

const gate = v.parse(notePath, "Gate.md");
const bridge = v.parse(notePath, "Bridge.md");
const host = v.parse(notePath, "Watch.md");

const context = {
  path: host,
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [
      { path: gate, title: "Gate", properties: { type: "general" as const } },
      { path: bridge, title: "Bridge", properties: { type: "general" as const } },
    ],
    createDirectories: defaultCreateDirectories,
  },
};

function read<Value, Failure>(result: Result.Result<Value, Failure>) {
  if (Result.isSuccess(result)) return result.value;

  throw new Error("Expected a valid PFM document or edit", { cause: result.error });
}

function applyEdits(source: string, edits: readonly RangeEdit[]) {
  let revised = source;

  for (const edit of [...edits].reverse()) {
    revised = revised.slice(0, edit.fromUtf16) + edit.insertLf + revised.slice(edit.toUtf16);
  }

  return revised;
}

type Entry = {
  label: string;
  form: "full" | "collapsed" | "inline";
  target: NotePath;
  shadowed: boolean;
};

const entry: fc.Arbitrary<Entry> = fc.record({
  label: fc.string({ unit: fc.constantFrom("Ω", "🧭", "路", "e\u0301"), minLength: 1 }),
  form: fc.constantFrom("full", "collapsed", "inline"),
  target: fc.constantFrom(gate, bridge),
  shadowed: fc.boolean(),
});

function authoredEntry({ label, form, target, shadowed }: Entry, index: number) {
  const name = `slot-${index}`;
  const content = form === "collapsed" ? name : `**${label}**`;
  const suffix = form === "collapsed" ? "[]" : form === "inline" ? `(${target})` : `[${name}]`;
  const image = `![Plan ${label}][${name}]`;
  const definition = `[${name}]: ${target}`;
  const duplicate = shadowed ? `\n[${name}]: ${target === gate ? bridge : gate}` : "";

  return {
    target,
    linked: `[${content}]${suffix} ${image}`,
    unlinked: `${content} ${image}`,
    definitions: definition + duplicate,
  };
}

it("preserves image and remaining link bindings across generated unlink commands", async () => {
  await Promise.resolve(
    fc.assert(
      fc.property(
        fc.array(entry, { minLength: 1, size: "-1" }),
        fc.constantFrom([gate], [bridge], [gate, bridge], [bridge, gate]),
        fc.boolean(),
        (entries, commands, marked) => {
          const relationships = entries.map(authoredEntry);
          const definitions = relationships.map(({ definitions }) => definitions).join("\n");
          const header = marked ? "<!-- prep-vibe: pfm-v1 -->\n\n" : "";
          const literal = "`[North Gate][slot-0]`";

          function expectedSource(removed: ReadonlySet<NotePath>) {
            return [
              header +
                relationships
                  .map(({ target, linked, unlinked }) => (removed.has(target) ? unlinked : linked))
                  .join("\n\n"),
              literal,
              definitions,
            ].join("\n\n");
          }

          let source = expectedSource(new Set());
          const removed = new Set<NotePath>();

          for (const target of commands) {
            const document = projectPfm(source, context);
            const { links } = read(document.referencesTo(target));
            const { edits } = read(document.planUnlink(links));

            source = applyEdits(source, edits);
            removed.add(target);
            expect(source).toBe(expectedSource(removed));

            const reopened = projectPfm(source, context);

            const bindings = read(reopened.readBindings()).map(({ kind, destination }) => [
              kind,
              destination,
            ]);

            const expected = relationships.flatMap(({ target }) =>
              removed.has(target)
                ? [["image", target]]
                : [
                    ["link", target],
                    ["image", target],
                  ],
            );

            expect(bindings).toEqual(expected);
          }
        },
      ),
    ),
  );
});

it("preserves a definition shared by a full reference and an image", () => {
  const source = "[North **Gate**][map] ![Plan][map]\n\n[map]: Gate.md\n[map]: Bridge.md";
  const document = projectPfm(source, context);
  const { links, definitions } = read(document.referencesTo(gate));
  const { edits } = read(document.planUnlink(links, definitions));

  expect(applyEdits(source, edits)).toBe(
    "North **Gate** ![Plan][map]\n\n[map]: Gate.md\n[map]: Bridge.md",
  );
});

it("allows draft text but refuses an unlink that would create a thematic break", () => {
  const source = "[----](Gate.md)\n\n:::ReadAloud[Unfinished]\n[";
  const document = projectPfm(source, context);
  const { links } = read(document.referencesTo(gate));

  expect(document.markdownLf).toBe(source);
  expect(document.planUnlink(links)).toBeFailure((error) => expect(error).toBe("unsafe-reference"));
});

it("keeps literal definitions out of live native reference bindings", () => {
  const source = [
    ":::ReadAloud[Editable]",
    "",
    "[Gate][map]",
    "",
    ":::",
    "",
    ":::Unsupported[Literal]",
    "",
    "[Gate][map]",
    "",
    "[map]: Bridge.md",
    "",
    ":::",
    "",
    "[map]: Gate.md",
  ].join("\n");

  const document = projectPfm(source, context);
  const publicLinks = read(document.referencesTo(gate));

  expect(publicLinks.links).toHaveLength(1);
  expect(read(document.referencesTo(bridge)).links).toEqual([]);
  expect(document.projection.inline.filter(({ kind }) => kind === "link")).toHaveLength(1);
  expect(document.readPassages().map(({ text }) => text)).toEqual([
    "Editable",
    "Gate",
    ":::Unsupported[Literal] [Gate][map] [map]: Bridge.md :::",
  ]);

  const { edits } = read(document.planUnlink(publicLinks.links));
  expect(applyEdits(source, edits)).toBe(source.replace("[Gate][map]", "Gate"));
});

it("removes a shadowing duplicate before unlinking the effective label", () => {
  const original = "[**Ω**][slot] ![Plan Ω][slot]\n\n[slot]: Gate.md\n[slot]: Bridge.md";
  const first = projectPfm(original, context);
  const duplicate = read(first.referencesTo(bridge));
  const duplicateEdit = read(first.planUnlink(duplicate.links, duplicate.definitions));
  const corrected = applyEdits(original, duplicateEdit.edits);

  expect(corrected).toBe("[**Ω**][slot] ![Plan Ω][slot]\n\n[slot]: Gate.md\n");

  const second = projectPfm(corrected, context);
  const reference = read(second.referencesTo(gate));
  const change = read(second.planUnlink(reference.links, reference.definitions));

  expect(applyEdits(corrected, change.edits)).toBe("**Ω** ![Plan Ω][slot]\n\n[slot]: Gate.md\n");
});

it("keeps the original effective definition when a later duplicate has the same destination", () => {
  const source = "[Gate][map] ![Plan][map]\n\n[map]: Gate.md\n[MAP]: Gate.md";
  const document = projectPfm(source, context);
  const { links, definitions } = read(document.referencesTo(gate));
  const { edits } = read(document.planUnlink(links, definitions));

  expect(applyEdits(source, edits)).toBe("Gate ![Plan][map]\n\n[map]: Gate.md\n");
});
