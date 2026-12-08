import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  notePath,
  noteTitle,
  type Campaign,
  type NoteEntry,
  type NotePath,
  type NoteTitle,
  type Snapshot,
  type TypedCreatePlan,
  type TypedNotePlan,
} from "../../workspace/campaign-workspace";
import { authorNoteLink } from "../../authoring/note-links/author-note-link";
import type { NoteType } from "../notes/note-properties";
import {
  InvalidNoteQueryRangeError,
  InvalidNoteTargetError,
  InvalidNoteTitleError,
  NotePathTakenError,
  NoteTitleTakenError,
} from "./note-creation-errors";
import { noteStarter } from "./note-starter";

const offset = v.pipe(v.number(), v.integer(), v.minValue(0));

const activeQuery = v.pipe(
  v.object({ fromUtf16: offset, toUtf16: offset, title: v.string() }),
  v.check(({ fromUtf16, toUtf16, title }) => toUtf16 - fromUtf16 === 1 + title.length),
);

export type ActiveQuery = v.InferOutput<typeof activeQuery>;

type TargetError = NotePathTakenError | InvalidNoteTargetError;

type PlanError =
  | TargetError
  | InvalidNoteTitleError
  | InvalidNoteQueryRangeError
  | NoteTitleTakenError;

const enteredTitle = v.pipe(
  v.string(),
  v.check((raw) => !/\p{Cc}/u.test(raw)),
  v.trim(),
  noteTitle,
);

export function parseNoteTitle(raw: string): Result.Result<NoteTitle, InvalidNoteTitleError> {
  return Result.pipe(
    Result.parse(enteredTitle, raw),
    Result.mapError((cause) => new InvalidNoteTitleError({ cause })),
  );
}

export function hasNoteTitle(notes: readonly NoteEntry[], title: NoteTitle) {
  const key = title.normalize().toLowerCase();

  return notes.some((note) => note.title.normalize().toLowerCase() === key);
}

export function planNoteIn(campaign: Campaign, sourcePath?: NotePath) {
  const occupied = new Set(campaign.notes.map(({ path }) => path.normalize()));

  if (sourcePath) occupied.add(sourcePath.normalize());

  function availableTarget(target: NotePath): Result.Result<NotePath, TargetError> {
    return occupied.has(target.normalize())
      ? Result.fail(new NotePathTakenError({ target }))
      : Result.succeed(target);
  }

  return function planNote(
    title: NoteTitle,
    type: NoteType,
  ): Result.Result<TypedNotePlan, TargetError> {
    const path = `${campaign.createDirectories[type]}/${title}.md`;

    return Result.pipe(
      Result.parse(notePath, path),
      Result.mapError((cause) => new InvalidNoteTargetError({ cause })),
      Result.andThen(availableTarget),
      Result.map((target) => ({ title, target, ...noteStarter(type, title) })),
    );
  };
}

function liveQueryTitle(
  source: Pick<Snapshot, "markdownLf">,
  query: ActiveQuery,
): Result.Result<NoteTitle, InvalidNoteQueryRangeError | InvalidNoteTitleError> {
  const liveQuery = v.pipe(
    activeQuery,
    v.check(({ fromUtf16, title }) => source.markdownLf.startsWith("@" + title, fromUtf16)),
  );

  return Result.pipe(
    Result.parse(liveQuery, query),
    Result.mapError((cause) => new InvalidNoteQueryRangeError({ cause })),
    Result.andThen(({ title }) => parseNoteTitle(title)),
  );
}

export function planLinkedNote(
  source: Pick<Snapshot, "path" | "markdownLf">,
  query: ActiveQuery,
  type: NoteType,
  campaign: Campaign,
): Result.Result<TypedCreatePlan, PlanError> {
  function planUnmatchedTitle(title: NoteTitle) {
    if (hasNoteTitle(campaign.notes, title)) return Result.fail(new NoteTitleTakenError({ title }));

    const planNote = planNoteIn(campaign, source.path);

    return planNote(title, type);
  }

  return Result.pipe(
    liveQueryTitle(source, query),
    Result.andThen(planUnmatchedTitle),
    Result.map((plan) => ({
      ...plan,
      ...authorNoteLink(source.path, { path: plan.target, title: plan.title }, query),
    })),
  );
}
