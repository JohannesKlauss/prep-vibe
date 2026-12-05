import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  notePath,
  noteTitle,
  type CreatePlan,
  type GeneralNotePlan,
  type NoteEntry,
  type NotePath,
  type Snapshot,
} from "./campaign-workspace";
import { relativeNoteDestination } from "./pfm-links";
import { pfmMarker } from "./note-protection";
import { escapePfmText, serializePfmLink } from "./pfm-serialization";

export type ActiveQuery = { fromUtf16: number; toUtf16: number; title: string };

export type PlanError = "invalid-title" | "invalid-query-range" | "path-taken";

export type GeneralNotePresentation = { label: string; canCreate: boolean };

type NoteProposalError = { kind: "invalid-title" | "path-taken"; message: string };

export function generalNoteMarkdown(title: CreatePlan["title"]) {
  const heading = escapePfmText(title).replaceAll("#", "\\#");

  return `${pfmMarker}\n\n# ${heading}\n\n`;
}

export function titleFromQuery(
  queryTitle: string,
): Result.Result<CreatePlan["title"], "invalid-title"> {
  const title = v.safeParse(noteTitle, queryTitle.trim());

  if (!title.success || /\p{Cc}/u.test(queryTitle)) {
    return Result.fail("invalid-title");
  }

  return Result.succeed(title.output);
}

export function targetForTitle(title: CreatePlan["title"], directory: string): NotePath {
  return v.parse(notePath, `${directory}/${title}.md`);
}

export function invalidTitlePrompt(title: string): string {
  return title.trim()
    ? "Use a visible note title without slashes or control characters."
    : "Type a note title";
}

export function proposeNotePath(
  queryTitle: string,
  notes: readonly NoteEntry[],
  directory = "Notes",
): Result.Result<GeneralNotePlan, NoteProposalError> {
  const title = titleFromQuery(queryTitle);

  if (Result.isFailure(title)) {
    return Result.fail({ kind: title.error, message: invalidTitlePrompt(queryTitle) });
  }

  const target = targetForTitle(title.value, directory);

  if (notes.some((note) => note.path.normalize() === target.normalize())) {
    return Result.fail({
      kind: "path-taken",
      message: `“${target}” already exists. Edit the title to try again.`,
    });
  }

  return Result.succeed({ title: title.value, target });
}

export function describeGeneralNote(
  proposal: ReturnType<typeof proposeNotePath>,
): GeneralNotePresentation {
  if (Result.isSuccess(proposal)) {
    return { label: `Create “${proposal.value.title}” as General note`, canCreate: true };
  }

  return { label: proposal.error.message, canCreate: false };
}

function matchesQuery(source: Pick<Snapshot, "markdownLf">, query: ActiveQuery) {
  const { fromUtf16, toUtf16, title } = query;

  if (![fromUtf16, toUtf16].every(Number.isInteger)) {
    return false;
  }

  if (fromUtf16 < 0 || toUtf16 > source.markdownLf.length) {
    return false;
  }

  return source.markdownLf.slice(fromUtf16, toUtf16) === "@" + title;
}

export function planNoteLink(
  source: Pick<Snapshot, "path" | "markdownLf">,
  query: ActiveQuery,
  notes: readonly NoteEntry[],
  directory?: string,
): Result.Result<CreatePlan, PlanError> {
  const { fromUtf16, toUtf16 } = query;

  if (!matchesQuery(source, query)) {
    return Result.fail("invalid-query-range");
  }

  const proposal = proposeNotePath(query.title, notes, directory);

  if (Result.isFailure(proposal)) {
    return Result.fail(proposal.error.kind);
  }

  const { target, title } = proposal.value;

  if (target.normalize() === source.path.normalize()) {
    return Result.fail("path-taken");
  }

  const destination = relativeNoteDestination(source.path, target);

  return Result.succeed({
    title,
    target,
    destination,
    linkEdit: {
      fromUtf16,
      toUtf16,
      insertLf: serializePfmLink(title, destination).source,
      lineEndings: [],
    },
  });
}
