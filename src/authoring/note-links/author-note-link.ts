import type {
  MarkdownDestination,
  NoteEntry,
  NotePath,
  RangeEdit,
} from "../../workspace/campaign-workspace";
import type { SourceRange } from "../pfm/pfm-tree";
import { serializePfmLink } from "../pfm/pfm-serialization";
import { relativeNoteDestination } from "./note-destination";

export type AuthoredNoteLink = {
  destination: MarkdownDestination;
  linkEdit: RangeEdit;
};

export function authorNoteLink(
  host: NotePath,
  target: NoteEntry,
  { fromUtf16, toUtf16 }: SourceRange,
): AuthoredNoteLink {
  const destination = relativeNoteDestination(host, target.path);
  const { source } = serializePfmLink(target.title, destination);

  return { destination, linkEdit: { fromUtf16, toUtf16, insertLf: source, lineEndings: [] } };
}
