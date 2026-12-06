import type { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import {
  compareNotes,
  groupNotes,
  markdownDestination,
  type Campaign,
  type NoteEntry,
  type NotePath,
  type TypedNoteEntry,
} from "./campaign-workspace";
import type { EditorChange } from "./editor-commands";
import { noteContext } from "./editor-pfm-state";
import { readFrontmatter } from "./note-document";
import { notePropertiesFromSnapshot, readYamlProperties } from "./note-properties";
import { relativeNoteDestination, resolveNoteLink } from "./pfm-links";
import { parentPropertyEdit } from "./room-parent-source";

export type RoomParent =
  | { kind: "unassigned" }
  | { kind: "location"; path: NotePath }
  | { kind: "unresolved"; destination: string };

export type RoomParentChange = { room: NotePath; parent: Option.Option<NotePath> };

export type RoomRailNode = { note: NoteEntry; rooms: readonly NoteEntry[] };

export type RoomRailGroup = { label: string; notes: readonly RoomRailNode[] };

export type ParentError = "not-room" | "not-location" | "metadata-unavailable" | "stale-source";

function findLocation(notes: readonly TypedNoteEntry[], path: NotePath) {
  return notes.find((note) => note.path === path && note.properties.type === "location");
}

type ParentCatalog = Pick<Campaign, "notes">;

export function resolveRoomParent(room: TypedNoteEntry, campaign: ParentCatalog): RoomParent {
  const { type, parent: destination } = room.properties;

  if (type !== "room" || destination === undefined) return { kind: "unassigned" };

  if (v.is(markdownDestination, destination)) {
    const link = resolveNoteLink({ campaign, path: room.path }, destination);

    if (link.kind === "campaign-note" && findLocation(campaign.notes, link.path)) {
      return { kind: "location", path: link.path };
    }
  }

  return { kind: "unresolved", destination };
}

export function groupNotesWithRooms(notes: readonly TypedNoteEntry[]): readonly RoomRailGroup[] {
  const children = new Map<NotePath, NoteEntry[]>();
  const topLevel: NoteEntry[] = [];

  for (const entry of notes) {
    const parent = resolveRoomParent(entry, { notes });

    if (parent.kind === "location") {
      const siblings = children.get(parent.path);

      if (siblings) siblings.push(entry);
      else children.set(parent.path, [entry]);
    } else {
      topLevel.push(entry);
    }
  }

  return groupNotes(topLevel).map(({ label, notes }) => ({
    label,
    notes: notes.map((note) => ({
      note,
      rooms: children.get(note.path)?.sort(compareNotes) ?? [],
    })),
  }));
}

export function planRoomParentChange(
  state: EditorState,
  campaign: Campaign,
  change: RoomParentChange,
): Result.Result<EditorChange, ParentError> {
  const room = campaign.notes.find((note) => note.path === change.room);

  if (room?.properties.type !== "room") return Result.fail("not-room");

  const parent = Option.isSome(change.parent) ? change.parent.value : undefined;

  if (parent && !findLocation(campaign.notes, parent)) return Result.fail("not-location");

  const context = state.facet(noteContext);

  if (
    context &&
    (context.path !== room.path || context.campaign.workspace !== campaign.workspace)
  ) {
    return Result.fail("stale-source");
  }

  const markdownLf = state.sliceDoc();
  const metadata = readFrontmatter(markdownLf);
  const properties = metadata?.format === "yaml" && readYamlProperties(metadata.header);

  if (!properties || !metadata) return Result.fail("metadata-unavailable");

  const source = notePropertiesFromSnapshot({ markdownLf });

  if (source.type !== "room" || source.parent !== room.properties.parent) {
    return Result.fail("stale-source");
  }

  const current = resolveRoomParent(room, campaign);

  if (
    (current.kind === "location" && current.path === parent) ||
    (current.kind === "unassigned" && !parent)
  ) {
    return Result.succeed({ changes: state.changes([]) });
  }

  const destination = parent && relativeNoteDestination(room.path, parent);
  const edit = parentPropertyEdit(metadata.header, properties, destination);

  if (!edit) return Result.fail("metadata-unavailable");

  const changes = state.changes({
    from: metadata.start + edit.from,
    to: metadata.start + (edit.to ?? edit.from),
    insert: edit.insert,
  });

  const updated = notePropertiesFromSnapshot({ markdownLf: changes.apply(state.doc).toString() });

  return updated.type === "room" && updated.parent === destination
    ? Result.succeed({ changes })
    : Result.fail("metadata-unavailable");
}
