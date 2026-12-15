import { Result } from "@praha/byethrow";
import { buildNoteHierarchy, type NoteHierarchy } from "../../campaign/note-parents/note-hierarchy";
import type { Campaign, NotePath, WorkspaceHandle } from "../../workspace/campaign-workspace";

export const headingLevels = [1, 2, 3, 4, 5, 6] as const;

export type HeadingLevel = (typeof headingLevels)[number];

export type PacketNote = Readonly<{
  path: NotePath;
  level: HeadingLevel;
  children: readonly PacketNote[];
}>;

export type PacketEdit =
  | { kind: "set-title"; title: string }
  | { kind: "set-level"; path: NotePath; level: HeadingLevel }
  | { kind: "add"; path: NotePath }
  | { kind: "move"; path: NotePath; before?: NotePath }
  | { kind: "detach"; path: NotePath; beforeRoot?: NotePath }
  | { kind: "exclude"; path: NotePath };

type PacketEditError = {
  kind: "note-unavailable" | "invalid-placement";
  path: NotePath;
};

type Placement = { note: PacketNote; parent?: NotePath; depth: number };

function headingAt(depth: number): HeadingLevel {
  return headingLevels[Math.min(depth, headingLevels.length - 1)];
}

function initialRoots(discovered: readonly NotePath[], hierarchy: NoteHierarchy) {
  const included = new Set(discovered.filter((path) => hierarchy.noteAt(path)));
  const children = new Map<NotePath | undefined, NotePath[]>();

  for (const path of included) {
    const placement = hierarchy.placementFor(path);

    const parent =
      placement.kind === "resolved" && included.has(placement.path) ? placement.path : undefined;

    const siblings = children.get(parent) ?? [];
    siblings.push(path);
    children.set(parent, siblings);
  }

  function branch(parent: NotePath | undefined, depth: number): readonly PacketNote[] {
    return (children.get(parent) ?? []).map((path) => ({
      path,
      level: headingAt(depth),
      children: branch(path, depth + 1),
    }));
  }

  return branch(undefined, 0);
}

function findNote(
  roots: readonly PacketNote[],
  path: NotePath,
  parent?: NotePath,
  depth = 0,
): Placement | undefined {
  for (const note of roots) {
    if (note.path === path) return { note, parent, depth };
    const nested = findNote(note.children, path, note.path, depth + 1);

    if (nested) return nested;
  }
}

function updateSiblings(
  roots: readonly PacketNote[],
  parent: NotePath | undefined,
  update: (siblings: readonly PacketNote[]) => readonly PacketNote[],
): readonly PacketNote[] {
  if (parent === undefined) return update(roots);

  return roots.map((note) => {
    const children =
      note.path === parent ? update(note.children) : updateSiblings(note.children, parent, update);

    return { ...note, children };
  });
}

function insert(
  siblings: readonly PacketNote[],
  note: PacketNote,
  before: NotePath | undefined,
): readonly PacketNote[] {
  const index =
    before === undefined ? siblings.length : siblings.findIndex(({ path }) => path === before);

  return [...siblings.slice(0, index), note, ...siblings.slice(index)];
}

function remove(roots: readonly PacketNote[], { note, parent }: Placement): readonly PacketNote[] {
  return updateSiblings(roots, parent, (siblings) =>
    siblings.filter(({ path }) => path !== note.path),
  );
}

function moveNote(
  roots: readonly PacketNote[],
  from: Placement,
  parent: NotePath | undefined,
  before: NotePath | undefined,
): Result.Result<readonly PacketNote[], PacketEditError> {
  if (before === from.note.path && from.parent === parent) return Result.succeed(roots);

  if (before !== undefined) {
    const target = findNote(roots, before);

    if (!target || target.parent !== parent) {
      return Result.fail({ kind: "invalid-placement", path: before });
    }
  }

  return Result.succeed(
    updateSiblings(remove(roots, from), parent, (siblings) => insert(siblings, from.note, before)),
  );
}

function addNote(
  roots: readonly PacketNote[],
  hierarchy: NoteHierarchy,
  path: NotePath,
): Result.Result<readonly PacketNote[], PacketEditError> {
  if (!hierarchy.noteAt(path)) return Result.fail({ kind: "note-unavailable", path });

  if (findNote(roots, path)) return Result.succeed(roots);
  const placement = hierarchy.placementFor(path);
  const parent = placement.kind === "resolved" ? findNote(roots, placement.path) : undefined;
  const node = { path, level: headingAt(parent ? parent.depth + 1 : 0), children: [] };

  return Result.succeed(
    updateSiblings(roots, parent?.note.path, (siblings) => [...siblings, node]),
  );
}

function changeLevel(roots: readonly PacketNote[], from: Placement, level: HeadingLevel) {
  return updateSiblings(roots, from.parent, (siblings) =>
    siblings.map((note) => (note === from.note ? { ...note, level } : note)),
  );
}

function* branchPaths(notes: readonly PacketNote[]): Generator<NotePath> {
  for (const note of notes) {
    yield note.path;
    yield* branchPaths(note.children);
  }
}

function editRoots(
  roots: readonly PacketNote[],
  hierarchy: NoteHierarchy,
  edit: Exclude<PacketEdit, { kind: "set-title" }>,
): Result.Result<readonly PacketNote[], PacketEditError> {
  if (edit.kind === "add") return addNote(roots, hierarchy, edit.path);
  const from = findNote(roots, edit.path);

  if (!from) return Result.fail({ kind: "note-unavailable", path: edit.path });

  switch (edit.kind) {
    case "exclude":
      return Result.succeed(remove(roots, from));
    case "move":
      return moveNote(roots, from, from.parent, edit.before);
    case "detach":
      return from.parent === undefined
        ? Result.fail({ kind: "invalid-placement", path: edit.path })
        : moveNote(roots, from, undefined, edit.beforeRoot);
    case "set-level":
      return Result.succeed(changeLevel(roots, from, edit.level));
  }
}

export class PacketPlan {
  readonly #hierarchy: NoteHierarchy;
  readonly #excluded: ReadonlySet<NotePath>;

  private constructor(
    readonly workspace: WorkspaceHandle,
    readonly title: string,
    readonly roots: readonly PacketNote[],
    hierarchy: NoteHierarchy,
    excluded: ReadonlySet<NotePath> = new Set(),
  ) {
    this.#hierarchy = hierarchy;
    this.#excluded = excluded;
  }

  static addDiscovered(plan: PacketPlan, discovered: PacketPlan) {
    if (plan.workspace !== discovered.workspace) return plan;
    const hierarchy = plan.#hierarchy;
    const excluded = plan.#excluded;
    let roots = plan.roots;

    for (const path of branchPaths(discovered.roots)) {
      if (excluded.has(path)) continue;
      const added = addNote(roots, hierarchy, path);

      if (Result.isSuccess(added)) roots = added.value;
    }

    return new PacketPlan(plan.workspace, plan.title, roots, hierarchy, excluded);
  }

  static create(this: void, campaign: Campaign, title: string, discovered: readonly NotePath[]) {
    const hierarchy = buildNoteHierarchy(campaign.notes);

    return new PacketPlan(
      campaign.workspace,
      title,
      initialRoots(discovered, hierarchy),
      hierarchy,
    );
  }

  static edit(
    this: void,
    plan: PacketPlan,
    edit: PacketEdit,
  ): Result.Result<PacketPlan, PacketEditError> {
    const { workspace, roots, title } = plan;
    const hierarchy = plan.#hierarchy;

    if (edit.kind === "set-title") {
      return Result.succeed(
        new PacketPlan(workspace, edit.title, roots, hierarchy, plan.#excluded),
      );
    }

    const removed = edit.kind === "exclude" ? findNote(roots, edit.path) : undefined;

    const excluded = removed
      ? new Set([...plan.#excluded, ...branchPaths([removed.note])])
      : plan.#excluded;

    return Result.pipe(
      editRoots(roots, hierarchy, edit),
      Result.map((updated) => new PacketPlan(workspace, title, updated, hierarchy, excluded)),
    );
  }
}

export const createPacketPlan = PacketPlan.create;
export const editPacket = PacketPlan.edit;
