import fc from "fast-check";
import { expect, test } from "vite-plus/test";
import { projectPfm } from "../../authoring/pfm/pfm";
import { applySourceEditStep, persistedText, reopenedText } from "../../drafts/source-edits";
import type { RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import { deletionFixture as fixture } from "./deletion-fixture";
import { planNoteDeletion } from "./note-deletion";

test("removes complete PFM directives while keeping surrounding source", async () => {
  const embeds = [
    '::NoteEmbed[Summary](destination="Gate.md")',
    '::NoteEmbed[Block](destination="Gate.md", anchor="e61ac0d2-8b78-4fe6-8a11-38d81dca588b")',
    '::NpcStatBlock[Card](note="Gate.md")',
  ];

  const prose = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });
  const kinds = fc.array(fc.constantFrom(...embeds), { minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(kinds, prose, (directives, preserved) => {
        const unrelated = '<NoteEmbed destination="Other.md" />';
        const watch = [preserved, ...directives, unrelated, preserved].join("\n\n");

        const { campaign, sources, target } = fixture({
          "Gate.md": "Gate",
          "Other.md": "Other",
          "Watch.md": watch,
        });

        expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
          ({ occurrences, rewrites }) => {
            expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(directives);
            expect(rewrites).toHaveLength(1);
            const remaining = preserved + "\n\n" + "\n".repeat(directives.length) + unrelated;
            expect(applyCleanup(sources[2], rewrites[0].changes)).toBe(
              remaining + "\n\n" + preserved,
            );
          },
        );
      }),
    ),
  );
});

test.each(['::NoteEmbed[Summary](destination="Gate.md")', '<NoteEmbed destination="Gate.md" />'])(
  "preserves separate prose paragraphs when removing %s",
  (embed) => {
    const watch = `[**Before**](Gate.md)\n${embed}\nAfter`;
    const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[**Before**](Gate.md)", embed]);
      expect(applyCleanup(sources[1], rewrites[0].changes)).toBe("**Before**\n\nAfter");
    });
  },
);

test.each(['::NoteEmbed[Summary](destination="Gate.md")', '<NoteEmbed destination="Gate.md" />'])(
  "keeps a CR and LF separate when deleting %s",
  (embed) => {
    const { campaign, sources, target } = fixture({
      "Gate.md": "Gate",
      "Watch.md": `Before\n${embed}\nAfter`,
    });

    const watch = { ...sources[1], lineEndings: ["cr", "lf"] as const };

    expect(planNoteDeletion(campaign, target, [sources[0], watch])).toBeSuccess(({ rewrites }) => {
      const rewritten = applySourceEditStep(watch, { changes: rewrites[0].changes });

      expect(rewritten && persistedText(rewritten)).toBe("Before\r\r\nAfter");
      expect(rewritten && reopenedText(rewritten)).toBe("Before\n\nAfter");
    });
  },
);

test("keeps a removed embed's passage anchor from binding to the next paragraph", () => {
  const marker = "<!-- prep-vibe:block e61ac0d2-8b78-4fe6-8a11-38d81dca588b -->";
  const watch = `${marker}\n::NoteEmbed[Summary](destination="Gate.md")\nSurviving prose\n`;
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(sources[1], rewrites[0].changes)).toBe(`${marker}\n\nSurviving prose\n`);
  });
});

test.each([
  {
    context: "trailing line whitespace",
    watch: 'Before\n<NoteEmbed destination="Gate.md" />  \nAfter',
    cleaned: "Before\n  \nAfter",
  },
  {
    context: "a tight list item",
    watch: '- Before\n  <NoteEmbed destination="Gate.md" />',
    cleaned: "- Before\n  ",
  },
])("deletes a standalone HTML embed with $context", ({ watch, cleaned }) => {
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(sources[1], rewrites[0].changes)).toBe(cleaned);
  });
});

test.each([
  '<NoteEmbed destination="Gate.md" />',
  '<NoteEmbed destination="Gate.md" />  ',
  '::NoteEmbed[Summary](destination="Gate.md")',
])("keeps sibling items tight when removing %s", (embed) => {
  const watch = `- Before\n  ${embed}\n- After`;
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(sources[1], rewrites[0].changes)).toBe("- Before\n- After");
  });
});

test("keeps a tight list and separates prose in the same cleanup", () => {
  const embed = '::NoteEmbed[Summary](destination="Gate.md")';
  const watch = `- Before\n  ${embed}\n- After\n\nEarlier\n${embed}\nLater`;
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(sources[1], rewrites[0].changes)).toBe(
      "- Before\n- After\n\nEarlier\n\nLater",
    );
  });
});

const leaf = '::NoteEmbed[Summary](destination="Gate.md")';

test.each([
  {
    layout: "a quoted list continuation",
    watch: `> - Before\n>   ${leaf}\n> - After`,
    cleaned: "> - Before\n> - After",
  },
  {
    layout: "a quoted list item that opens with an embed",
    watch: `> 2. ${leaf}\n>    After\n> 3. Sibling`,
    cleaned: "> 2. After\n> 3. Sibling",
  },
  {
    layout: "an item with consecutive opening embeds",
    watch: `- ${leaf}\n  ${leaf}\n  After\n- Sibling`,
    cleaned: "- After\n- Sibling",
  },
  {
    layout: "a loose list with existing paragraphs",
    watch: `- Before\n  ${leaf}\n  Continued\n\n- After`,
    cleaned: "- Before\n  \n  Continued\n\n- After",
  },
])("preserves $layout when removing embeds", ({ watch, cleaned }) => {
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(sources[1], rewrites[0].changes)).toBe(cleaned);
  });
});

test("reports a list item whose marker would become prose after removing its only content", () => {
  const { campaign, sources, target } = fixture({
    "Gate.md": "Gate",
    "Watch.md": `- ${leaf}\n- Sibling`,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Watch.md"] }),
  );
});

test.each([leaf, '<NoteEmbed destination="Gate.md" />'])(
  "keeps a native soft break between surviving list item lines when removing %s",
  (embed) => {
    const { campaign, sources, target } = fixture({
      "Gate.md": "Gate",
      "Watch.md": `- A\n  ${embed}\n  B`,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
      expect(applyCleanup(sources[1], rewrites[0].changes)).toBe("- A\n  B");
    });
  },
);

test("preserves tight and loose list layouts in the same cleanup", async () => {
  const tightItems = fc.constantFrom(
    { source: `- Tight\n  ${leaf}\n- Sibling`, cleaned: "- Tight\n- Sibling" },
    { source: `- Tight\n  ${leaf}\n  Continued`, cleaned: "- Tight\n  Continued" },
    { source: `2. ${leaf}\n   Tight\n3. Sibling`, cleaned: "2. Tight\n3. Sibling" },
  );

  const looseItems = fc.constantFrom(
    { source: `- Loose\n  ${leaf}\n\n- Sibling`, cleaned: "- Loose\n  \n\n- Sibling" },
    {
      source: `- Loose\n  ${leaf}\n  Continued\n\n- Sibling`,
      cleaned: "- Loose\n  \n  Continued\n\n- Sibling",
    },
    { source: `- ${leaf}\n  Loose\n\n- Sibling`, cleaned: "- Loose\n\n- Sibling" },
  );

  await Promise.resolve(
    fc.assert(
      fc.property(
        tightItems,
        looseItems,
        fc.boolean(),
        fc.boolean(),
        (tight, loose, quoteTight, quoteLoose) => {
          const watch =
            quoted(tight.source, quoteTight) + "\n\nBreak\n\n" + quoted(loose.source, quoteLoose);

          const cleaned =
            quoted(tight.cleaned, quoteTight) + "\n\nBreak\n\n" + quoted(loose.cleaned, quoteLoose);

          const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

          expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
            ({ occurrences, rewrites }) => {
              expect(occurrences).toHaveLength(2);
              expect(applyCleanup(sources[1], rewrites[0].changes)).toBe(cleaned);
            },
          );
        },
      ),
    ),
  );
});

test("keeps literal inline content and unrelated embeds across a removed list boundary", async () => {
  const adjacent = fc.constantFrom(
    "Text",
    "<em>Literal</em>",
    "{value}",
    "<!-- keep this comment -->",
    '<NoteEmbed destination="Other.md" />',
  );

  const removed = fc.constantFrom(leaf, '<NoteEmbed destination="Gate.md" />');

  await Promise.resolve(
    fc.assert(
      fc.property(adjacent, adjacent, removed, (before, after, embed) => {
        const watch = `- Start\n  ${before}\n  ${embed}\n  ${after}\n  End\n- Sibling`;
        const cleaned = `- Start\n  ${before}\n  ${after}\n  End\n- Sibling`;

        const { campaign, sources, target } = fixture({
          "Gate.md": "Gate",
          "Other.md": "Other",
          "Watch.md": watch,
        });

        expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
          ({ occurrences, rewrites }) => {
            expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([embed]);
            expect(applyCleanup(sources[2], rewrites[0].changes)).toBe(cleaned);
          },
        );
      }),
    ),
  );
});

test("keeps legacy embeds active across parsed list leaders", async () => {
  const leaders = fc.constantFrom(
    { opening: "- ", continuation: "  ", sibling: "- " },
    { opening: "2. ", continuation: "   ", sibling: "3. " },
  );

  const removed = fc.constantFrom(leaf, '<NoteEmbed destination="Gate.md" />');

  const kept = fc.constantFrom(
    '<NoteEmbed destination="Other.md" />',
    '<NpcStatBlock label="Other" note="Other.md" />',
  );

  await Promise.resolve(
    fc.assert(
      fc.property(
        leaders,
        removed,
        kept,
        fc.boolean(),
        ({ opening, continuation, sibling }, embed, other, quote) => {
          const tail = `\n${continuation}After\n${sibling}Sibling`;
          const watch = quoted(`${opening}${embed}\n${continuation}${other}${tail}`, quote);
          const expected = quoted(`${opening}${other}${tail}`, quote);

          const { campaign, sources, target } = fixture({
            "Gate.md": "Gate",
            "Other.md": "Other",
            "Watch.md": watch,
          });

          expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
            ({ occurrences, rewrites }) => {
              expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([embed]);
              const cleaned = applyCleanup(sources[2], rewrites[0].changes);

              expect(cleaned).toBe(expected);
              const document = projectPfm(cleaned ?? "", { campaign, path: sources[2].path });

              expect(document.referencesTo(sources[1].path)).toBeSuccess(({ embeds }) => {
                expect(embeds).toHaveLength(1);
              });
            },
          );
        },
      ),
    ),
  );
});

test.each(["- Before %s", "> %s after"])("keeps HTML in prose literal with %s", (layout) => {
  const watch = layout.replace("%s", '<NoteEmbed destination="Gate.md" />');
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([]);
    expect(rewrites).toEqual([]);
  });
});

function quoted(markdown: string, enabled: boolean) {
  return enabled
    ? markdown
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
    : markdown;
}

function applyCleanup(source: Snapshot, changes: readonly RangeEdit[]) {
  return applySourceEditStep(source, { changes })?.markdownLf;
}
