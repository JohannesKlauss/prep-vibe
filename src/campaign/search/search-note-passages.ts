import { Option } from "byenull";
import { projectPfm, type NoteContext, type SourceRange } from "../../authoring/pfm/pfm";
import {
  sameSearchVersion,
  type RankedExcerpt,
  type SearchPassage,
  type SearchSource,
} from "./note-search";

export function projectSearchPassages(
  source: SearchSource,
  context: NoteContext,
): readonly SearchPassage[] {
  const pfm = source.document ?? projectPfm(source.markdownLf, context);

  return pfm.readPassages().map((passage) => ({
    ...passage,
    path: source.note.path,
    version: source.version,
  }));
}

export function resolveSearchJump(
  excerpt: RankedExcerpt,
  opened: SearchSource,
  context: NoteContext,
): Option.Option<SourceRange> {
  const { passage } = excerpt;

  if (passage.path !== opened.note.path) return Option.none();

  if (sameSearchVersion(passage.version, opened.version)) return Option.some(passage.range);

  let match: SourceRange | undefined;

  for (const candidate of projectSearchPassages(opened, context)) {
    if (candidate.text !== passage.text) continue;

    if (match) return Option.none();

    match = candidate.range;
  }

  return Option.some(match);
}
