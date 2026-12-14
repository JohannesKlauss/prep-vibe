import * as v from "valibot";
import { indexNoteLinks } from "../../authoring/note-links/note-destination";
import {
  compareNotes,
  markdownDestination,
  type NotePath,
  type TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { parentTypeFor } from "../notes/note-properties";
import { indexParentEdges } from "./parent-edges";

export type ParentReference =
  | { kind: "unassigned" }
  | { kind: "resolved"; path: NotePath; destination: string }
  | { kind: "unresolved"; destination: string };

export type ParentPlacement = ParentReference | { kind: "cycle"; destination: string };

type NoteLookup = (path: NotePath) => TypedNoteEntry | undefined;

type LinkResolver = ReturnType<typeof indexNoteLinks>;

function parentReference(
  { path, properties: { type, parent: destination } }: TypedNoteEntry,
  noteAt: NoteLookup,
  resolveLink: LinkResolver,
): ParentReference {
  if (destination === undefined) return { kind: "unassigned" };

  const parentType = parentTypeFor(type);

  if (parentType && v.is(markdownDestination, destination)) {
    const link = resolveLink(path, destination);

    if (link.kind === "campaign-note" && noteAt(link.path)?.properties.type === parentType) {
      return { kind: "resolved", path: link.path, destination };
    }
  }

  return { kind: "unresolved", destination };
}

export type NoteHierarchy = {
  noteAt: NoteLookup;
  referenceFor(path: NotePath): ParentReference;
  placementFor(path: NotePath): ParentPlacement;
  childrenOf(path: NotePath): readonly NotePath[];
  eligibleParents(path: NotePath): readonly TypedNoteEntry[];
};

export function buildNoteHierarchy(notes: readonly TypedNoteEntry[]): NoteHierarchy {
  const byPath = new Map(notes.map((note) => [note.path, note]));
  const noteAt: NoteLookup = (path) => byPath.get(path);
  const resolveLink = indexNoteLinks(notes);
  const references = new Map<NotePath, ParentReference>();
  const parents = new Map<NotePath, NotePath>();

  for (const note of notes) {
    const reference = parentReference(note, noteAt, resolveLink);
    references.set(note.path, reference);

    if (reference.kind === "resolved") parents.set(note.path, reference.path);
  }

  const edges = indexParentEdges(parents);

  const parentNotes = notes
    .filter(({ properties: { type } }) => type === parentTypeFor(type))
    .sort(compareNotes);

  function referenceFor(path: NotePath): ParentReference {
    return references.get(path) ?? { kind: "unassigned" };
  }

  return {
    noteAt,
    referenceFor,
    placementFor(path) {
      const reference = referenceFor(path);

      return reference.kind === "resolved" && edges.formsCycle(path)
        ? { kind: "cycle", destination: reference.destination }
        : reference;
    },
    childrenOf(path) {
      return edges.childrenOf(path);
    },
    eligibleParents(path) {
      const parentType = parentTypeFor(noteAt(path)?.properties.type);

      if (!parentType) return [];

      const blocked = edges.selfAndDescendants(path);

      return parentNotes.filter(
        (note) => note.properties.type === parentType && !blocked.has(note.path),
      );
    },
  };
}
