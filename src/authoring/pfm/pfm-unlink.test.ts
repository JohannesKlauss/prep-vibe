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
    pdfs: [],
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
  image: boolean;
  shadowed: boolean;
};

const entry: fc.Arbitrary<Entry> = fc.record({
  label: fc.string({ unit: fc.constantFrom("Ω", "🧭", "路", "e\u0301"), minLength: 1 }),
  form: fc.constantFrom("full", "collapsed", "inline"),
  target: fc.constantFrom(gate, bridge),
  image: fc.boolean(),
  shadowed: fc.boolean(),
});

function authoredEntry({ label, form, target, image, shadowed }: Entry, index: number) {
  const name = `slot-${index}`;
  const content = form === "collapsed" ? name : `**${label}**`;
  const suffix = form === "collapsed" ? "[]" : form === "inline" ? `(${target})` : `[${name}]`;
  const imageUse = image ? ` ![Plan ${label}][${name}]` : "";

  const definitions = [{ target, source: `[${name}]: ${target}`, survives: image }];

  if (shadowed) {
    const other = target === gate ? bridge : gate;

    definitions.push({ target: other, source: `[${name}]: ${other}`, survives: false });
  }

  return {
    target,
    image,
    linked: `[${content}]${suffix}${imageUse}`,
    unlinked: content + imageUse,
    definitions,
  };
}

type Relationships = ReturnType<typeof authoredEntry>[];

function expectedSource(
  relationships: Relationships,
  removed: ReadonlySet<NotePath>,
  header: string,
) {
  const uses = relationships.map(({ target, linked, unlinked }) =>
    removed.has(target) ? unlinked : linked,
  );

  const definitions = relationships.flatMap(({ definitions }) =>
    definitions.map(({ source, survives, target }) =>
      removed.has(target) && !survives ? "" : source,
    ),
  );

  return [header + uses.join("\n\n"), "`[North Gate][slot-0]`", definitions.join("\n")].join(
    "\n\n",
  );
}

function expectedBindings(relationships: Relationships, removed: ReadonlySet<NotePath>) {
  return relationships.flatMap(({ target, image }) => {
    const bindings = [];

    if (!removed.has(target)) bindings.push(["link", target]);

    if (image) bindings.push(["image", target]);

    return bindings;
  });
}

function definitionsToRemove(relationships: Relationships, target: NotePath) {
  return relationships
    .flatMap(({ definitions }) =>
      definitions.flatMap((definition) =>
        definition.target === target && !definition.survives ? [definition.source] : [],
      ),
    )
    .sort();
}

function checkUnlinkCommands(
  relationships: Relationships,
  commands: readonly NotePath[],
  marked: boolean,
) {
  const removed = new Set<NotePath>();
  const header = marked ? "<!-- prep-vibe: pfm-v1 -->\n\n" : "";
  let source = expectedSource(relationships, removed, header);

  for (const target of commands) {
    const document = projectPfm(source, context);
    const { edits, removedDefinitions } = read(document.planUnlinkTo(target));

    const removedSource = removedDefinitions
      .map(({ range }) => source.slice(range.fromUtf16, range.toUtf16))
      .sort();

    expect(removedSource).toEqual(definitionsToRemove(relationships, target));

    source = applyEdits(source, edits);
    removed.add(target);
    expect(source).toBe(expectedSource(relationships, removed, header));

    const reopened = projectPfm(source, context);

    const bindings = read(reopened.readBindings()).map(({ kind, destination }) => [
      kind,
      destination,
    ]);

    expect(bindings).toEqual(expectedBindings(relationships, removed));
  }
}

it("preserves known bindings and removes only unused definitions across unlink commands", async () => {
  await Promise.resolve(
    fc.assert(
      fc.property(
        fc.array(entry, { minLength: 1, size: "-1" }),
        fc.constantFrom([gate], [bridge], [gate, bridge], [bridge, gate]),
        fc.boolean(),
        (entries, commands, marked) =>
          checkUnlinkCommands(entries.map(authoredEntry), commands, marked),
      ),
    ),
  );
});

it("preserves a definition shared by a full reference and an image", () => {
  const source = "[North **Gate**][map] ![Plan][map]\n\n[map]: Gate.md\n[map]: Bridge.md";
  const document = projectPfm(source, context);
  const { edits } = read(document.planUnlinkTo(gate));

  expect(applyEdits(source, edits)).toBe(
    "North **Gate** ![Plan][map]\n\n[map]: Gate.md\n[map]: Bridge.md",
  );
});

it("allows draft text but refuses an unlink that would create a thematic break", () => {
  const source = "[----](Gate.md)\n\n:::ReadAloud[Unfinished]\n[";
  const document = projectPfm(source, context);

  expect(document.markdownLf).toBe(source);
  expect(document.planUnlinkTo(gate)).toBeFailure((error) =>
    expect(error).toBe("unsafe-reference"),
  );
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

  const { edits } = read(document.planUnlinkTo(gate));
  expect(applyEdits(source, edits)).toBe(
    source.replace("[Gate][map]", "Gate").replace("[map]: Gate.md", ""),
  );
});

it("removes a shadowing duplicate before unlinking the effective label", () => {
  const original = "[**Ω**][slot] ![Plan Ω][slot]\n\n[slot]: Gate.md\n[slot]: Bridge.md";
  const first = projectPfm(original, context);
  const duplicateEdit = read(first.planUnlinkTo(bridge));
  const corrected = applyEdits(original, duplicateEdit.edits);

  expect(corrected).toBe("[**Ω**][slot] ![Plan Ω][slot]\n\n[slot]: Gate.md\n");

  const second = projectPfm(corrected, context);
  const change = read(second.planUnlinkTo(gate));

  expect(applyEdits(corrected, change.edits)).toBe("**Ω** ![Plan Ω][slot]\n\n[slot]: Gate.md\n");
});

it("keeps the original effective definition when a later duplicate has the same destination", () => {
  const source = "[Gate][map] ![Plan][map]\n\n[map]: Gate.md\n[MAP]: Gate.md";
  const document = projectPfm(source, context);
  const { edits } = read(document.planUnlinkTo(gate));

  expect(applyEdits(source, edits)).toBe("Gate ![Plan][map]\n\n[map]: Gate.md\n");
});

it("removes embeds resolved to the requested target and preserves other directives", () => {
  const bridgeEmbed = '<NpcStatBlock label="Bridge" note="Bridge.md" />';
  const gateEmbed = '<NoteEmbed destination="Gate.md" />';
  const source = `${bridgeEmbed}\n\n${gateEmbed}`;
  const document = projectPfm(source, context);

  expect(read(document.referencesTo(bridge)).embeds).toHaveLength(1);

  const { edits, embeds } = read(document.planUnlinkTo(gate));

  expect(embeds).toHaveLength(1);
  expect(applyEdits(source, edits)).toBe(`${bridgeEmbed}\n\n`);
});

it("verifies the tight item cleanup while requiring its literal source and neighboring breaks", () => {
  const embed = '::NoteEmbed[Summary](destination="Gate.md")';
  const source = `- Before\n  ${embed}\n  {value}\n- *Sibling*\n  **Continuation**`;
  const plan = read(projectPfm(source, context).planUnlinkTo(gate));
  const cleaned = "- Before\n  {value}\n- *Sibling*\n  **Continuation**";

  expect(plan.verifies({ markdownLf: cleaned, lineEndings: [] })).toBe(true);
  expect(
    plan.verifies({ markdownLf: cleaned.replace("{value}", "{other}"), lineEndings: [] }),
  ).toBe(false);
  expect(
    plan.verifies({
      markdownLf: cleaned.replace("\n  **Continuation**", " **Continuation**"),
      lineEndings: [],
    }),
  ).toBe(false);
});
