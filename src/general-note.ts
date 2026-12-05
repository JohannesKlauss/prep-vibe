import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  markdownDestination,
  notePath,
  noteTitle,
  type CreatePlan,
  type GeneralNotePlan,
  type NoteEntry,
  type Snapshot,
} from "./campaign-workspace";
import { pfmMarker } from "./note-protection";
import { escapePfmText, serializePfmLink } from "./pfm-serialization";

export type ActiveQuery = { fromUtf16: number; toUtf16: number; title: string };

export type PlanError = "invalid-title" | "invalid-query-range" | "path-taken";

export type GeneralNotePresentation = { label: string; canCreate: boolean };

function encodeSegment(segment: string) {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function generalNoteMarkdown(title: CreatePlan["title"]) {
  const heading = escapePfmText(title).replaceAll("#", "\\#");

  return `${pfmMarker}\n\n# ${heading}\n\n`;
}

export function proposeGeneralNote(
  queryTitle: string,
  notes: readonly NoteEntry[],
  directory = "Notes",
): Result.Result<GeneralNotePlan, "invalid-title" | "path-taken"> {
  const title = v.safeParse(noteTitle, queryTitle.trim());

  if (!title.success || /\p{Cc}/u.test(queryTitle)) {
    return Result.fail("invalid-title");
  }

  const target = v.parse(notePath, `${directory}/${title.output}.md`);

  if (notes.some((note) => note.path.normalize() === target.normalize())) {
    return Result.fail("path-taken");
  }

  return Result.succeed({ title: title.output, target });
}

export function describeGeneralNote(
  title: string,
  proposal: ReturnType<typeof proposeGeneralNote>,
  directory: string,
): GeneralNotePresentation {
  if (Result.isSuccess(proposal)) {
    return { label: `Create “${proposal.value.title}” as General note`, canCreate: true };
  }

  if (!title.trim()) {
    return { label: "Type a note title", canCreate: false };
  }

  const label =
    proposal.error === "path-taken"
      ? `“${directory}/${title.trim()}.md” already exists. Edit the title to try again.`
      : "Use a visible note title without slashes or control characters.";

  return { label, canCreate: false };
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

export function planGeneralNote(
  source: Pick<Snapshot, "path" | "markdownLf">,
  query: ActiveQuery,
  notes: readonly NoteEntry[],
  directory?: string,
): Result.Result<CreatePlan, PlanError> {
  const { fromUtf16, toUtf16 } = query;

  if (!matchesQuery(source, query)) {
    return Result.fail("invalid-query-range");
  }

  const proposal = proposeGeneralNote(query.title, notes, directory);

  if (Result.isFailure(proposal)) {
    return proposal;
  }

  const { target, title } = proposal.value;
  const from = source.path.split("/").slice(0, -1);
  const to = target.split("/");
  let common = 0;

  while (common < from.length && from[common] === to[common]) {
    common += 1;
  }

  const relative =
    "../".repeat(from.length - common) + to.slice(common).map(encodeSegment).join("/");

  const destination = v.parse(markdownDestination, relative);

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
