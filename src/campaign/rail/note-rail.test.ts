import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, type TypedNoteEntry } from "../../workspace/campaign-workspace";
import { noteRail } from "./note-rail";

it("allows a drop on a Location or one of its Rooms to select the same parent", () => {
  fc.assert(
    fc.property(fc.array(fc.boolean(), { minLength: 1 }), (attached) => {
      const location: TypedNoteEntry = {
        path: v.parse(notePath, "Port.md"),
        title: "Port",
        properties: { type: "location" },
      };

      const rooms: TypedNoteEntry[] = attached.map((linked, index) => ({
        path: v.parse(notePath, `Room ${index}.md`),
        title: `Room ${index}`,
        properties: { type: "room", parent: linked ? "Port.md" : "Missing.md" },
      }));

      const rail = noteRail([location, ...rooms]);
      expect(rail.locations).toEqual([location]);
      expect(rail.roomPaths).toEqual(new Set(rooms.map(({ path }) => path)));
      expect(rail.dropParents.get(location.path)).toBe(location.path);

      for (const [index, room] of rooms.entries()) {
        expect(rail.dropParents.get(room.path)).toBe(attached[index] ? location.path : undefined);
      }
    }),
  );
});
