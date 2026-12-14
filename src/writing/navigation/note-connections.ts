import { Result } from "@praha/byethrow";
import type { PfmDocument } from "../../authoring/pfm/pfm";
import type { NoteEntry, NotePath } from "../../workspace/campaign-workspace";

export type NoteConnections = {
  outgoing: readonly NoteEntry[];
  incoming: readonly NoteEntry[];
};

export function linkedNotePaths(document: PfmDocument): ReadonlySet<NotePath> {
  const bindings = document.readBindings();
  const targets = new Set<NotePath>();

  if (Result.isFailure(bindings)) return targets;

  for (const binding of bindings.value) {
    if (binding.kind === "link" && binding.target.kind === "campaign-note") {
      const { path } = binding.target;

      if (path !== document.context.path) targets.add(path);
    }
  }

  return targets;
}

export function connectionsForNote(
  notes: readonly NoteEntry[],
  links: ReadonlyMap<NotePath, ReadonlySet<NotePath>>,
  path: NotePath,
): NoteConnections {
  const targets = links.get(path);
  const byPath = new Map(notes.map((note) => [note.path, note]));
  const outgoing: NoteEntry[] = [];

  for (const target of targets ?? []) {
    const note = byPath.get(target);

    if (note) outgoing.push(note);
  }

  return {
    outgoing,
    incoming: notes.filter((note) => links.get(note.path)?.has(path)),
  };
}
