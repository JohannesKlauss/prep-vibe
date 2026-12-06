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
import {
  notePropertiesFromSnapshot,
  readProperties,
  readYamlProperties,
  sameNoteProperties,
  type NoteProperties,
  type YamlNoteProperties,
} from "./note-properties";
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

type RoomSource = { start: number; header: string; yaml: YamlNoteProperties };

function roomSource(
  state: EditorState,
  expected: NoteProperties,
): Result.Result<RoomSource, ParentError> {
  const metadata = readFrontmatter(state.sliceDoc());

  if (metadata?.format !== "yaml") return Result.fail("metadata-unavailable");

  const yaml = readYamlProperties(metadata.header);

  if (!yaml) return Result.fail("metadata-unavailable");

  return sameNoteProperties(readProperties(yaml), expected)
    ? Result.succeed({ start: metadata.start, header: metadata.header, yaml })
    : Result.fail("stale-source");
}

function planParentProperty(
  state: EditorState,
  source: RoomSource,
  destination?: string,
): Result.Result<EditorChange, ParentError> {
  const edit = parentPropertyEdit(source.header, source.yaml, destination);

  if (!edit) return Result.fail("metadata-unavailable");

  const changes = state.changes({
    from: source.start + edit.from,
    to: source.start + (edit.to ?? edit.from),
    insert: edit.insert,
  });

  const updated = notePropertiesFromSnapshot({ markdownLf: changes.apply(state.doc).toString() });

  return sameNoteProperties(updated, { type: "room", parent: destination })
    ? Result.succeed({ changes })
    : Result.fail("metadata-unavailable");
}

function sameParent(current: RoomParent, parent: NotePath | undefined) {
  switch (current.kind) {
    case "location":
      return current.path === parent;
    case "unassigned":
      return parent === undefined;
    case "unresolved":
      return false;
  }
}

function matchesContext(state: EditorState, campaign: Campaign, path: NotePath) {
  const context = state.facet(noteContext);

  return !context || (context.path === path && context.campaign.workspace === campaign.workspace);
}

export function planRoomParentChange(
  state: EditorState,
  campaign: Campaign,
  change: RoomParentChange,
): Result.Result<EditorChange, ParentError> {
  const room = campaign.notes.find((note) => note.path === change.room);

  if (room?.properties.type !== "room") return Result.fail("not-room");

  const parent = Option.unwrap(undefined)(change.parent);

  if (parent && !findLocation(campaign.notes, parent)) return Result.fail("not-location");

  if (!matchesContext(state, campaign, room.path)) return Result.fail("stale-source");

  const source = roomSource(state, room.properties);

  if (Result.isFailure(source)) return source;

  if (sameParent(resolveRoomParent(room, campaign), parent)) {
    return Result.succeed({ changes: state.changes([]) });
  }

  return planParentProperty(
    state,
    source.value,
    parent && relativeNoteDestination(room.path, parent),
  );
}
