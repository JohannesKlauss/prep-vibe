import {
  compareNotes,
  groupNotes,
  type NoteEntry,
  type NotePath,
  type TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { buildNoteHierarchy, type NoteHierarchy } from "../note-parents/note-hierarchy";
import { parentTypeFor } from "../notes/note-properties";

export type RailNode = {
  note: TypedNoteEntry;
  parent?: TypedNoteEntry;
  children: RailNode[];
};

export type RailGroup = {
  folder: string;
  label: string;
  roots: readonly RailNode[];
};

function noteFolder(path: NotePath) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function activeRailPath(hierarchy: NoteHierarchy, current: NotePath | undefined) {
  const ancestors = new Set<NotePath>();

  if (current === undefined || !hierarchy.noteAt(current)) return { ancestors };

  let root = current;

  for (let placement = hierarchy.placementFor(root); placement.kind === "resolved";) {
    root = placement.path;
    ancestors.add(root);
    placement = hierarchy.placementFor(root);
  }

  return { folder: noteFolder(root), ancestors };
}

export function noteRail(notes: readonly TypedNoteEntry[], hierarchy = buildNoteHierarchy(notes)) {
  const roots: NoteEntry[] = [];

  const nodes = new Map<NotePath, RailNode>(
    notes.map((note) => [note.path, { note, children: [] }]),
  );

  const draggablePaths = new Set<NotePath>();
  const dropParents = new Map<NotePath, NotePath>();

  for (const node of nodes.values()) {
    const {
      path,
      properties: { type },
    } = node.note;

    const placement = hierarchy.placementFor(path);
    const parentType = parentTypeFor(type);

    node.children = hierarchy
      .childrenOf(path)
      .map((child) => nodes.get(child)!)
      .sort((left, right) => compareNotes(left.note, right.note));

    for (const child of node.children) child.parent = node.note;

    if (placement.kind !== "resolved") roots.push(node.note);

    if (parentType) draggablePaths.add(path);

    if (type === parentType) dropParents.set(path, path);
    else if (placement.kind === "resolved") dropParents.set(path, placement.path);
  }

  const groups: RailGroup[] = groupNotes(roots).map(({ label, notes }) => ({
    folder: noteFolder(notes[0].path),
    label,
    roots: notes.map(({ path }) => nodes.get(path)!),
  }));

  return { groups, draggablePaths, dropParents };
}
