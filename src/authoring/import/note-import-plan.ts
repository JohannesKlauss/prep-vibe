import { migrate_document } from "@mdsvex/migrate";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { diffChars } from "diff";
import {
  disjointRanges,
  detectNoteFormat,
  metadataEnd,
  pfmMarker,
  protectedComments,
  wholeCommentLine,
  type HiddenRange,
} from "../pfm/note-protection";
import { rawHtmlRanges } from "../pfm/pfm-tree";

export const noteFormats = ["pfm", "obsidian"] as const;

export type NoteFormat = (typeof noteFormats)[number];

type SourceChange = { from: number; to: number; insert: string };

export class NoteImportError extends ErrorFactory({
  name: "NoteImportError",
  fields: ErrorFactory.fields<{
    reason: "diff-limit" | "protected-text-changed" | "migration-failed" | "staging-failed";
  }>(),
  message:
    "Prep Vibe couldn’t convert this note. The file is still available in its original format.",
}) {}

function diffSource(source: string, range: HiddenRange, replacement: string) {
  // Bound the effort on divergent documents such as large legacy tables.
  const chunks = diffChars(source.slice(range.from, range.to), replacement, {
    maxEditLength: 10_000,
  });

  if (!chunks) {
    return Result.fail(new NoteImportError({ reason: "diff-limit" }));
  }

  const changes: SourceChange[] = [];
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

  return Result.succeed(changes);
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

function migrationGaps(note: ObsidianImport, anchors: ImportAnchor[], output: string) {
  const { source } = note;
  const gaps: { range: HiddenRange; replacement: string }[] = [];
  let previousSource = note.start;
  let previousOutput = 0;
  let insert = note.marker;

  for (const anchor of anchors) {
    const { token } = anchor;
    const pos = output.indexOf(token);

    if (pos < previousOutput || output.indexOf(token, pos + token.length) >= 0) {
      return Result.fail(new NoteImportError({ reason: "protected-text-changed" }));
    }

    gaps.push({
      range: { from: previousSource, to: anchor.from },
      replacement: insert + output.slice(previousOutput, pos),
    });
    previousSource = anchor.to;
    previousOutput = pos + token.length;
    insert = "";
  }

  gaps.push({
    range: { from: previousSource, to: source.length },
    replacement: insert + output.slice(previousOutput),
  });

  return Result.succeed(gaps);
}

function planObsidianImport(note: ObsidianImport) {
  const migrated = Result.try({
    try: () => {
      const { anchors, masked } = protectImport(note);
      const { code, notes } = migrate_document(masked);

      return { anchors, code, notices: notes.map(({ message }) => message) };
    },
    catch: (cause) => new NoteImportError({ reason: "migration-failed", cause }),
  });

  return Result.pipe(
    migrated,
    Result.andThen(({ anchors, code, notices }) =>
      Result.pipe(
        migrationGaps(note, anchors, code),
        Result.andThen((gaps) =>
          Result.sequence(gaps, ({ range, replacement }) =>
            diffSource(note.source, range, replacement),
          ),
        ),
        Result.map((groups) => ({ changes: groups.flat(), notices })),
      ),
    ),
  );
}

type NoteImportPlan =
  | { kind: "already-marked" }
  | { kind: "prepare"; changes: SourceChange[]; notices: string[] };

export function planNoteImport(
  source: string,
  format: NoteFormat,
): Result.Result<NoteImportPlan, NoteImportError> {
  if (detectNoteFormat(source) === "marked-pfm") {
    return Result.succeed({ kind: "already-marked" });
  }

  const start = metadataEnd(source);
  const marker = `${start > 0 && source[start - 1] !== "\n" ? "\n" : ""}${pfmMarker}\n\n`;

  if (format === "pfm") {
    return Result.succeed({
      kind: "prepare",
      changes: [{ from: start, to: start, insert: marker }],
      notices: [],
    });
  }

  return Result.pipe(
    planObsidianImport({ source, start, marker }),
    Result.map((plan) => ({ kind: "prepare", ...plan })),
  );
}
