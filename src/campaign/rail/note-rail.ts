import {
  compareNotes,
  type NotePath,
  type TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { groupNotesWithRooms } from "../room-parents/room-parent";

export function noteRail(notes: readonly TypedNoteEntry[]) {
  const groups = groupNotesWithRooms(notes);
  const locations = notes.filter((note) => note.properties.type === "location").sort(compareNotes);

  const roomPaths = new Set(
    notes.flatMap(({ path, properties }) => (properties.type === "room" ? [path] : [])),
  );

  const dropParents = new Map<NotePath, NotePath>(locations.map(({ path }) => [path, path]));

  for (const group of groups) {
    for (const { note, rooms } of group.notes) {
      for (const room of rooms) dropParents.set(room.path, note.path);
    }
  }

  return { groups, locations, roomPaths, dropParents };
}
