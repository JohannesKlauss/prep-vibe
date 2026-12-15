import { Result } from "@praha/byethrow";
import { buildNoteHierarchy } from "../../campaign/note-parents/note-hierarchy";
import type { Campaign, NotePath, WorkspaceHandle } from "../../workspace/campaign-workspace";

export type PacketNote = Readonly<{
  path: NotePath;
  included: boolean;
  children: readonly PacketNote[];
}>;

export type PacketEdit =
  | { kind: "set-title"; title: string }
  | { kind: "set-included"; path: NotePath; included: boolean }
  | { kind: "move"; path: NotePath; before?: NotePath }
  | { kind: "detach"; path: NotePath };

type PacketEditError = {
  kind: "note-unavailable" | "invalid-placement";
  path: NotePath;
};

type Placement = { note: PacketNote; parent?: NotePath; root: NotePath };

function initialOutline(catalog: Campaign["notes"], discovered: readonly NotePath[]) {
  const hierarchy = buildNoteHierarchy(catalog);
  const included = new Set(discovered.filter((path) => hierarchy.noteAt(path)));
  const ordered = new Set([...included, ...catalog.map(({ path }) => path)]);
  const children = new Map<NotePath | undefined, NotePath[]>();

  for (const path of ordered) {
    const placement = hierarchy.placementFor(path);

    const parent =
      placement.kind === "resolved" && (!included.has(path) || included.has(placement.path))
        ? placement.path
        : undefined;

    const siblings = children.get(parent) ?? [];
    siblings.push(path);
    children.set(parent, siblings);
  }

  function branches(parent?: NotePath): readonly PacketNote[] {
    return (children.get(parent) ?? []).map((path) => ({
      path,
      included: included.has(path),
      children: branches(path),
    }));
  }

  return branches();
}

function selectedRoots(outline: readonly PacketNote[]): readonly PacketNote[] {
  const roots: PacketNote[] = [];

  function collect(notes: readonly PacketNote[], siblings: PacketNote[]) {
    for (const note of notes) {
      if (!note.included) {
        collect(note.children, roots);
        continue;
      }

      const children: PacketNote[] = [];
      siblings.push({ ...note, children });
      collect(note.children, children);
    }
  }

  collect(outline, roots);

  return roots;
}

function findNote(
  outline: readonly PacketNote[],
  path: NotePath,
  parent?: NotePath,
  root?: NotePath,
): Placement | undefined {
  for (const note of outline) {
    const containingRoot = root ?? note.path;

    if (note.path === path) return { note, parent, root: containingRoot };
    const nested = findNote(note.children, path, note.path, containingRoot);

    if (nested) return nested;
  }
}

function updateSiblings(
  outline: readonly PacketNote[],
  parent: NotePath | undefined,
  update: (siblings: readonly PacketNote[]) => readonly PacketNote[],
): readonly PacketNote[] {
  if (parent === undefined) return update(outline);

  return outline.map((note) => {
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

function remove(
  outline: readonly PacketNote[],
  { note, parent }: Placement,
): readonly PacketNote[] {
  return updateSiblings(outline, parent, (siblings) =>
    siblings.filter(({ path }) => path !== note.path),
  );
}

function moveNote(
  outline: readonly PacketNote[],
  from: Placement,
  before: NotePath | undefined,
): Result.Result<readonly PacketNote[], PacketEditError> {
  if (before === from.note.path) return Result.succeed(outline);

  if (before !== undefined) {
    const target = findNote(outline, before);

    if (!target || target.parent !== from.parent) {
      return Result.fail({ kind: "invalid-placement", path: before });
    }
  }

  return Result.succeed(
    updateSiblings(remove(outline, from), from.parent, (siblings) =>
      insert(siblings, from.note, before),
    ),
  );
}

function detachNote(
  outline: readonly PacketNote[],
  from: Placement,
): Result.Result<readonly PacketNote[], PacketEditError> {
  if (from.parent === undefined) {
    return Result.fail({ kind: "invalid-placement", path: from.note.path });
  }

  const rootIndex = outline.findIndex(({ path }) => path === from.root);

  return Result.succeed(insert(remove(outline, from), from.note, outline[rootIndex + 1]?.path));
}

function uncheck(note: PacketNote): PacketNote {
  return { ...note, included: false, children: note.children.map(uncheck) };
}

function* branchPaths(notes: readonly PacketNote[]): Generator<NotePath> {
  for (const note of notes) {
    yield note.path;
    yield* branchPaths(note.children);
  }
}

function checkDiscovered(
  outline: readonly PacketNote[],
  discovered: ReadonlySet<NotePath>,
  excluded: ReadonlySet<NotePath>,
): readonly PacketNote[] {
  return outline.map((note) => ({
    ...note,
    included: note.included || (discovered.has(note.path) && !excluded.has(note.path)),
    children: checkDiscovered(note.children, discovered, excluded),
  }));
}

export class PacketPlan {
  readonly roots: readonly PacketNote[];
  readonly #excluded: ReadonlySet<NotePath>;

  private constructor(
    readonly workspace: WorkspaceHandle,
    readonly title: string,
    readonly outline: readonly PacketNote[],
    excluded: ReadonlySet<NotePath> = new Set(),
  ) {
    this.roots = selectedRoots(outline);
    this.#excluded = excluded;
  }

  static addDiscovered(plan: PacketPlan, discovered: PacketPlan) {
    if (plan.workspace !== discovered.workspace) return plan;
    const excluded = plan.#excluded;
    const updated = checkDiscovered(plan.outline, new Set(branchPaths(discovered.roots)), excluded);

    return new PacketPlan(plan.workspace, plan.title, updated, excluded);
  }

  static create(this: void, campaign: Campaign, title: string, discovered: readonly NotePath[]) {
    return new PacketPlan(campaign.workspace, title, initialOutline(campaign.notes, discovered));
  }

  static edit(
    this: void,
    plan: PacketPlan,
    edit: PacketEdit,
  ): Result.Result<PacketPlan, PacketEditError> {
    const { workspace, outline, title } = plan;
    const excluded = plan.#excluded;

    if (edit.kind === "set-title") {
      return Result.succeed(new PacketPlan(workspace, edit.title, outline, excluded));
    }

    const from = findNote(outline, edit.path);

    if (!from) return Result.fail({ kind: "note-unavailable", path: edit.path });

    if (edit.kind === "set-included") {
      const replacement = edit.included ? { ...from.note, included: true } : uncheck(from.note);

      const updated = updateSiblings(outline, from.parent, (siblings) =>
        siblings.map((note) => (note === from.note ? replacement : note)),
      );

      const omitted = edit.included
        ? excluded
        : new Set([...excluded, ...branchPaths([from.note])]);

      return Result.succeed(new PacketPlan(workspace, title, updated, omitted));
    }

    const updated =
      edit.kind === "move" ? moveNote(outline, from, edit.before) : detachNote(outline, from);

    return Result.pipe(
      updated,
      Result.map((notes) => new PacketPlan(workspace, title, notes, excluded)),
    );
  }
}

export const createPacketPlan = PacketPlan.create;
export const editPacket = PacketPlan.edit;
