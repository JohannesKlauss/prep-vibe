import { ChangeSet, StateEffect, type Text, type Transaction } from "@codemirror/state";
import type { EditStep, LineEnding } from "../../workspace/campaign-workspace";

const endingMarkers = { lf: "1", crlf: "2", cr: "3" } as const;
const restoredEndings = ["lf", "crlf", "cr"] as const satisfies readonly LineEnding[];

const historyEndings = StateEffect.define<ChangeSet>({
  map(inverse, changes) {
    if (changes.empty) return inverse;

    if (inverse.length === changes.length) return inverse.map(changes);
  },
});

type SerializedSection = number | [number, ...string[]];

function tagText(lines: readonly string[], endings: readonly LineEnding[], first: number) {
  let tagged = ".".repeat(lines[0].length);

  for (let index = 1; index < lines.length; index += 1) {
    tagged += endingMarkers[endings[first + index - 1]] + ".".repeat(lines[index].length);
  }

  return tagged;
}

export function rememberHistoryEndings(
  changes: ChangeSet,
  before: Text,
  endings: readonly LineEnding[],
) {
  if (!endings.length || changes.empty) return [];

  const sections: SerializedSection[] = changes.invert(before).toJSON();
  let at = 0;
  let taggedBreak = false;

  const tagged = sections.map((section) => {
    if (!Array.isArray(section)) {
      at += section;

      return section;
    }

    const [replaced, ...lines] = section;

    if (!lines.length) return section;

    const inserted = tagText(lines, endings, before.lineAt(at).number - 1);
    at += inserted.length;
    taggedBreak ||= lines.length > 1;

    return [replaced, inserted];
  });

  // Keep the inverse's exact sections and UTF-16 lengths. Mapping this copy
  // moves each ending with the insertion CodeMirror will actually restore.
  return taggedBreak ? [historyEndings.of(ChangeSet.fromJSON(tagged))] : [];
}

function insertedEndings(tr: Transaction) {
  const effect = tr.effects.find((effect) => effect.is(historyEndings));

  if (effect?.value.newLength !== tr.newDoc.length) return;

  const endings = new Map<number, LineEnding>();

  effect.value.iterChanges((_from, _to, fromAfter, _toAfter, insert) => {
    for (const { index, 0: marker } of insert.toString().matchAll(/[123]/g))
      endings.set(fromAfter + index, restoredEndings[Number(marker) - 1]);
  });

  return endings;
}

export function restoreHistoryEndings(tr: Transaction, step: EditStep): EditStep {
  const endings = insertedEndings(tr);

  if (!endings?.size) return step;

  let delta = 0;

  return {
    changes: step.changes.map((change) => {
      const { fromUtf16, toUtf16, insertLf, lineEndings } = change;
      const fromAfter = fromUtf16 + delta;
      delta += insertLf.length - (toUtf16 - fromUtf16);

      const restored = Array.from(
        insertLf.matchAll(/\n/g),
        ({ index }, line) => endings.get(fromAfter + index) ?? lineEndings[line],
      );

      return { ...change, lineEndings: restored };
    }),
  };
}
