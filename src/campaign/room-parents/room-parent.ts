import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import {
  compareNotes,
  groupNotes,
  markdownDestination,
  type Campaign,
  type MarkdownDestination,
  type NoteEntry,
  type NotePath,
  type TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { readFrontmatter } from "../notes/note-document";
import {
  notePropertiesFromSnapshot,
  readProperties,
  readYamlProperties,
  sameNoteProperties,
  type NoteProperties,
  type YamlNoteProperties,
} from "../notes/note-properties";
import {
  relativeNoteDestination,
  resolveNoteLink,
} from "../../authoring/note-links/note-destination";
import { parentPropertyEdits } from "./room-parent-source";
import { preservesRoomMetadata } from "./room-parent-metadata";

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

function linkedLocation(room: TypedNoteEntry, campaign: ParentCatalog, destination: string) {
  if (!v.is(markdownDestination, destination)) return undefined;

  const link = resolveNoteLink({ campaign, path: room.path }, destination);

  return link.kind === "campaign-note" ? findLocation(campaign.notes, link.path) : undefined;
}

export function resolveRoomParent(room: TypedNoteEntry, campaign: ParentCatalog): RoomParent {
  const { type, parent: destination } = room.properties;

  if (type !== "room" || destination === undefined) return { kind: "unassigned" };

  const location = linkedLocation(room, campaign, destination);

  return location ? { kind: "location", path: location.path } : { kind: "unresolved", destination };
}

function notesByParent(notes: readonly TypedNoteEntry[]) {
  const groups = new Map<NotePath | undefined, NoteEntry[]>();
  const campaign = { notes };

  for (const note of notes) {
    const parent = resolveRoomParent(note, campaign);
    const location = parent.kind === "location" ? parent.path : undefined;
    const siblings = groups.get(location) ?? [];

    siblings.push(note);
    groups.set(location, siblings);
  }

  return groups;
}

export function groupNotesWithRooms(notes: readonly TypedNoteEntry[]): readonly RoomRailGroup[] {
  const groups = notesByParent(notes);

  return groupNotes(groups.get(undefined) ?? []).map(({ label, notes }) => ({
    label,
    notes: notes.map((note) => ({
      note,
      rooms: groups.get(note.path)?.sort(compareNotes) ?? [],
    })),
  }));
}

type RoomSource = { start: number; header: string; yaml: YamlNoteProperties };

function roomSource(
  markdownLf: string,
  expected: NoteProperties,
): Result.Result<RoomSource, ParentError> {
  const metadata = readFrontmatter(markdownLf);

  if (metadata?.format !== "yaml") return Result.fail("metadata-unavailable");

  const yaml = readYamlProperties(metadata.header);

  if (!yaml) return Result.fail("metadata-unavailable");

  return sameNoteProperties(readProperties(yaml), expected)
    ? Result.succeed({ start: metadata.start, header: metadata.header, yaml })
    : Result.fail("stale-source");
}

export type RoomParentEdit = {
  changes: readonly { from: number; to: number; insert: string }[];
  properties: NoteProperties;
};

function planParentProperty(
  markdownLf: string,
  source: RoomSource,
  destination?: MarkdownDestination,
): Result.Result<RoomParentEdit, ParentError> {
  const edits = parentPropertyEdits(source, destination);

  if (!edits) return Result.fail("metadata-unavailable");

  const changes = edits.map(({ from, to = from, insert = "" }) => ({
    from: source.start + from,
    to: source.start + to,
    insert,
  }));

  const rewritten = changes.reduceRight(
    (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
    markdownLf,
  );

  const updated = notePropertiesFromSnapshot({ markdownLf: rewritten });

  return sameNoteProperties(updated, { type: "room", parent: destination }) &&
    preservesRoomMetadata(markdownLf, rewritten)
    ? Result.succeed({ changes, properties: updated })
    : Result.fail("metadata-unavailable");
}

function sameParent(current: RoomParent, parent: NotePath | undefined) {
  if (current.kind === "location") return current.path === parent;

  return current.kind === "unassigned" && parent === undefined;
}

function selectRoomAndParent(campaign: Campaign, change: RoomParentChange) {
  const room = campaign.notes.find((note) => note.path === change.room);

  if (room?.properties.type !== "room") return Result.fail("not-room" as const);

  const parent = Option.unwrap(undefined)(change.parent);

  return parent === undefined || findLocation(campaign.notes, parent)
    ? Result.succeed({ room, parent })
    : Result.fail("not-location" as const);
}

export function planRoomParentChange(
  markdownLf: string,
  campaign: Campaign,
  change: RoomParentChange,
): Result.Result<RoomParentEdit, ParentError> {
  return Result.pipe(
    selectRoomAndParent(campaign, change),
    Result.bind("source", ({ room }) => roomSource(markdownLf, room.properties)),
    Result.andThen(({ room, parent, source }) =>
      sameParent(resolveRoomParent(room, campaign), parent)
        ? Result.succeed({ changes: [], properties: room.properties })
        : planParentProperty(
            markdownLf,
            source,
            parent && relativeNoteDestination(room.path, parent),
          ),
    ),
  );
}
