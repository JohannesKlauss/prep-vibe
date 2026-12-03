import { migrate_document } from "@mdsvex/migrate";
import { Result } from "@praha/byethrow";
import { diffChars } from "diff";
import type { Snapshot } from "./campaign-workspace";
import { stageSourceChanges } from "./editor-line-endings";
import {
  markerEnd,
  metadataEnd,
  pfmMarker,
  protectedComments,
  wholeCommentLine,
} from "./note-protection";
import { rawHtmlRanges } from "./pfm";

export type NoteFormat = "pfm" | "obsidian";

type SourceChange = { from: number; to: number; insert: string };

export function detectNoteFormat(source: string) {
  return markerEnd(source) ? "marked-pfm" : "needs-choice";
}

function diffSource(before: string, after: string, offset: number, changes: SourceChange[]) {
  // Bound the effort on divergent documents such as large legacy tables.
  const chunks = diffChars(before, after, { maxEditLength: 10_000 });

  if (!chunks) {
    throw new Error("Markdown conversion exceeded the diff limit.");
  }

  let pending: SourceChange | undefined;

  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      if (pending) {
        changes.push(pending);
        pending = undefined;
      }

      offset += chunk.value.length;
      continue;
    }

    pending ??= { from: offset, to: offset, insert: "" };

    if (chunk.added) {
      pending.insert += chunk.value;
    } else {
      offset += chunk.value.length;
      pending.to = offset;
    }
  }

  if (pending) {
    changes.push(pending);
  }
}

function importSource(source: string, start: number, prefix: string) {
  const protectedRanges = [
    ...protectedComments(source),
    ...rawHtmlRanges(source, start).map(({ fromUtf16, toUtf16 }) => ({
      from: fromUtf16,
      to: toUtf16,
    })),
  ].sort((a, b) => a.from - b.from || b.to - a.to);

  const anchors: typeof protectedRanges = [];

  for (const item of protectedRanges) {
    if (item.from >= (anchors.at(-1)?.to ?? start)) {
      anchors.push(item);
    }
  }

  let name = "prepVibeProtectedComment";

  while (source.includes(name)) {
    name += "X";
  }

  let masked = "";
  let offset = start;

  const placeholders = anchors.map((range, index) => {
    const inline = `${name}${index}End`;
    const whole = wholeCommentLine(source, range);
    const token = whole === range ? inline : `<!-- ${inline} -->`;
    masked += source.slice(offset, range.from) + token;
    offset = range.to;

    return token;
  });

  const result = migrate_document(masked + source.slice(offset));
  const changes: SourceChange[] = [];
  let previousSource = start;
  let previousOutput = 0;
  let insert = prefix;

  for (const [index, anchor] of anchors.entries()) {
    const token = placeholders[index];
    const pos = result.code.indexOf(token);

    if (pos < previousOutput || result.code.indexOf(token, pos + token.length) >= 0) {
      throw new Error("Markdown conversion moved or duplicated a protected comment.");
    }

    diffSource(
      source.slice(previousSource, anchor.from),
      insert + result.code.slice(previousOutput, pos),
      previousSource,
      changes,
    );
    previousSource = anchor.to;
    previousOutput = pos + token.length;
    insert = "";
  }

  diffSource(
    source.slice(previousSource),
    insert + result.code.slice(previousOutput),
    previousSource,
    changes,
  );

  return { changes, notices: result.notes.map(({ message }) => message) };
}

export function prepareNote(snapshot: Snapshot, format: NoteFormat) {
  const source = snapshot.markdownLf;

  if (detectNoteFormat(source) === "marked-pfm") {
    return Result.succeed({ snapshot, preparation: undefined, notices: [] });
  }

  const start = metadataEnd(source);
  const marker = `${start > 0 && source[start - 1] !== "\n" ? "\n" : ""}${pfmMarker}\n\n`;

  try {
    const { changes, notices } =
      format === "obsidian"
        ? importSource(source, start, marker)
        : { changes: [{ from: start, to: start, insert: marker }], notices: [] };

    const { markdownLf, lineEndings, step } = stageSourceChanges(snapshot, changes);

    return Result.succeed({
      snapshot: { ...snapshot, markdownLf, lineEndings },
      preparation: step,
      notices,
    });
  } catch {
    return Result.fail(
      "Prep Vibe couldn’t convert this note. The file is still available in its original format.",
    );
  }
}
