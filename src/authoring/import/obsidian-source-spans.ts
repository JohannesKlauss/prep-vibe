import { ChangeSet, Text } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { range, replaceRanges, type SourceRange } from "../pfm/pfm-tree";
import { planNoteImport } from "./note-import-plan";

export function importObsidian(markdownLf: string) {
  const plan = planNoteImport(markdownLf, "obsidian");

  if (Result.isFailure(plan) || plan.value.kind !== "prepare") return;

  const source = Text.of(markdownLf.split("\n"));
  const changes = ChangeSet.of(plan.value.changes, source.length);

  return changes.apply(source).toString();
}

function tagBoundaries(markdownLf: string, spans: readonly SourceRange[], prefix: string) {
  const boundaries = spans.flatMap(({ fromUtf16, toUtf16 }, index) => [
    { offset: fromUtf16, tag: 2 * index },
    { offset: toUtf16, tag: 2 * index + 1 },
  ]);

  return replaceRanges(
    markdownLf,
    boundaries
      .sort((a, b) => a.offset - b.offset)
      .map(({ offset, tag }) => ({
        span: range(offset, offset),
        replace: () => `${prefix}${tag}End`,
      })),
  );
}

function readTagOffsets(proof: string, tagPattern: RegExp, tagCount: number) {
  const offsets = new Map<number, number>();
  let removed = 0;

  for (const match of proof.matchAll(tagPattern)) {
    const tag = Number(match[1]);

    if (tag >= tagCount || offsets.has(tag)) return;

    offsets.set(tag, match.index - removed);
    removed += match[0].length;
  }

  return offsets.size === tagCount ? offsets : undefined;
}

export function importedObsidianSpans(
  markdownLf: string,
  imported: string,
  spans: readonly SourceRange[],
) {
  let prefix = "PrepVibeBacklinkBoundary";

  while (markdownLf.includes(prefix) || imported.includes(prefix)) prefix += "X";

  const tagged = tagBoundaries(markdownLf, spans, prefix);
  const proof = tagged === undefined ? undefined : importObsidian(tagged);
  const tagPattern = new RegExp(`${prefix}(\\d+)End`, "g");

  // Migration can move definitions. Accept the measured positions only when the tags
  // leave the real imported document byte-for-byte identical after erasure.
  if (proof === undefined || proof.replace(tagPattern, "") !== imported) return;

  const offsets = readTagOffsets(proof, tagPattern, 2 * spans.length);

  if (!offsets) return;

  return spans.map((_, index) => range(offsets.get(2 * index)!, offsets.get(2 * index + 1)!));
}
