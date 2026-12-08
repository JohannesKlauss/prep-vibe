import { migrate_document } from "@mdsvex/migrate";
import { Result } from "@praha/byethrow";
import { diffChars } from "diff";
import type { Snapshot } from "../../workspace/campaign-workspace";
import { stageSourceChanges } from "../../drafts/source-edits";
import {
  disjointRanges,
  markerEnd,
  metadataEnd,
  pfmMarker,
  protectedComments,
  wholeCommentLine,
  type HiddenRange,
} from "../pfm/note-protection";
import { rawHtmlRanges } from "../pfm/pfm";

export const noteFormats = ["pfm", "obsidian"] as const;

export type NoteFormat = (typeof noteFormats)[number];

type SourceChange = { from: number; to: number; insert: string };

export function detectNoteFormat(source: string) {
  return markerEnd(source) ? "marked-pfm" : "needs-choice";
}

function diffSource(
  source: string,
  range: HiddenRange,
  replacement: string,
  changes: SourceChange[],
) {
  // Bound the effort on divergent documents such as large legacy tables.
  const chunks = diffChars(source.slice(range.from, range.to), replacement, {
    maxEditLength: 10_000,
  });

  if (!chunks) {
    throw new Error("Markdown conversion exceeded the diff limit.");
  }

  let offset = range.from;
  let pending: SourceChange | undefined;

  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      pending = undefined;
      offset += chunk.value.length;
      continue;
    }

    if (!pending) {
      pending = { from: offset, to: offset, insert: "" };
      changes.push(pending);
    }

    if (chunk.added) {
      pending.insert += chunk.value;
    } else {
      offset += chunk.value.length;
      pending.to = offset;
    }
  }
}

function placeholderPrefix(source: string) {
  let name = "prepVibeProtectedComment";

  while (source.includes(name)) {
    name += "X";
  }

  return name;
}

type ImportAnchor = HiddenRange & { token: string };

type ObsidianImport = { source: string; start: number; marker: string };

function protectImport({ source, start }: ObsidianImport) {
  const ranges = disjointRanges(
    [
      ...protectedComments(source),
      ...rawHtmlRanges(source, start).map(({ fromUtf16, toUtf16 }) => ({
        from: fromUtf16,
        to: toUtf16,
      })),
    ],
    start,
  );

  const name = placeholderPrefix(source);
  let masked = "";
  let offset = start;

  const anchors = ranges.map((range, index) => {
    const inline = `${name}${index}End`;
    const whole = wholeCommentLine(source, range);
    const token = whole === range ? inline : `<!-- ${inline} -->`;
    masked += source.slice(offset, range.from) + token;
    offset = range.to;

    return { ...range, token };
  });

  return { anchors, masked: masked + source.slice(offset) };
}

function migratedChanges(note: ObsidianImport, anchors: ImportAnchor[], output: string) {
  const { source } = note;
  const changes: SourceChange[] = [];
  let previousSource = note.start;
  let previousOutput = 0;
  let insert = note.marker;

  for (const anchor of anchors) {
    const { token } = anchor;
    const pos = output.indexOf(token);

    if (pos < previousOutput || output.indexOf(token, pos + token.length) >= 0) {
      throw new Error("Markdown conversion moved or duplicated a protected comment.");
    }

    diffSource(
      source,
      { from: previousSource, to: anchor.from },
      insert + output.slice(previousOutput, pos),
      changes,
    );
    previousSource = anchor.to;
    previousOutput = pos + token.length;
    insert = "";
  }

  diffSource(
    source,
    { from: previousSource, to: source.length },
    insert + output.slice(previousOutput),
    changes,
  );

  return changes;
}

function importSource(note: ObsidianImport) {
  const { anchors, masked } = protectImport(note);
  const result = migrate_document(masked);
  const changes = migratedChanges(note, anchors, result.code);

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
        ? importSource({ source, start, marker })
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
