import {
  compareNotes,
  groupNotes,
  type NoteEntry,
  type NotePath,
  type TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { buildNoteHierarchy, type NoteHierarchy } from "../note-parents/note-hierarchy";
import { parentTypeFor } from "../notes/note-properties";

type RailRow = { note: NoteEntry; parent?: NoteEntry; depth: number };

function flattenRows(roots: readonly NoteEntry[], hierarchy: NoteHierarchy) {
  const rows: RailRow[] = [];
  const pending: RailRow[] = roots.map((note) => ({ note, depth: 0 })).reverse();

  while (pending.length) {
    const row = pending.pop()!;

    rows.push(row);

    const children = hierarchy
      .childrenOf(row.note.path)
      .map((path) => hierarchy.noteAt(path)!)
      .sort(compareNotes);

    for (const note of children.reverse()) {
      pending.push({ note, parent: row.note, depth: row.depth + 1 });
    }
  }

  return rows;
}

export function noteRail(notes: readonly TypedNoteEntry[], hierarchy = buildNoteHierarchy(notes)) {
  const roots: NoteEntry[] = [];
  const draggablePaths = new Set<NotePath>();
  const dropParents = new Map<NotePath, NotePath>();

  for (const note of notes) {
    const {
      path,
      properties: { type },
    } = note;

    const placement = hierarchy.placementFor(path);
    const parentType = parentTypeFor(type);

    if (placement.kind !== "resolved") roots.push(note);

    if (parentType) draggablePaths.add(path);

    if (type === parentType) dropParents.set(path, path);
    else if (placement.kind === "resolved") dropParents.set(path, placement.path);
  }

  const groups = groupNotes(roots).map(({ label, notes }) => ({
    label,
    rows: flattenRows(notes, hierarchy),
  }));

  return { groups, draggablePaths, dropParents };
}
