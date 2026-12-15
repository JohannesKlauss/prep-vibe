import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, type TypedNoteEntry } from "../../workspace/campaign-workspace";
import { buildNoteHierarchy } from "../note-parents/note-hierarchy";
import { activeRailPath, noteRail, type RailNode } from "./note-rail";

function notesIn(nodes: readonly RailNode[]): TypedNoteEntry[] {
  return nodes.flatMap(({ note, children }) => [note, ...notesIn(children)]);
}

it("locates the current note's section through its strict ancestors", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 30 }), fc.nat(), (length, selection) => {
      const root: TypedNoteEntry = {
        path: v.parse(notePath, "Harbor.md"),
        title: "Harbor",
        properties: { type: "location" },
      };

      const nested: TypedNoteEntry[] = Array.from({ length }, (_, index) => ({
        path: v.parse(notePath, `Campaign/Level${index}.md`),
        title: `Level ${index}`,
        properties: {
          type: "location",
          parent: index === 0 ? "../Harbor.md" : `Level${index - 1}.md`,
        },
      }));

      const other: TypedNoteEntry = {
        path: v.parse(notePath, "Campaign/Island.md"),
        title: "Island",
        properties: { type: "location" },
      };

      const chain = [root, ...nested];
      const notes = [...chain, other];
      const hierarchy = buildNoteHierarchy(notes);
      const index = selection % chain.length;

      expect(activeRailPath(hierarchy, chain[index].path)).toEqual({
        folder: "",
        ancestors: new Set(chain.slice(0, index).map(({ path }) => path)),
      });
      expect(activeRailPath(hierarchy, other.path)).toEqual({
        folder: "Campaign",
        ancestors: new Set(),
      });
      expect(
        noteRail(notes, hierarchy).groups.map(({ folder, label }) => ({ folder, label })),
      ).toEqual([
        { folder: "", label: "Campaign" },
        { folder: "Campaign", label: "Campaign" },
      ]);
    }),
  );
});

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
      expect(rail.draggablePaths).toEqual(new Set([location, ...rooms].map(({ path }) => path)));
      expect(rail.dropParents.get(location.path)).toBe(location.path);

      for (const [index, room] of rooms.entries()) {
        expect(rail.dropParents.get(room.path)).toBe(attached[index] ? location.path : undefined);
      }
    }),
  );
});

it.each(["location", "faction"] as const)(
  "keeps every saved %s cycle member reachable and its valid children nested",
  (type) => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30 }), fc.nat(), (cycleLength, attachment) => {
        const members: TypedNoteEntry[] = Array.from({ length: cycleLength }, (_, index) => ({
          path: v.parse(notePath, `Roots/Note${index}.md`),
          title: `Note ${index}`,
          properties: { type, parent: `Note${(index + 1) % cycleLength}.md` },
        }));

        const parent = members[attachment % cycleLength];

        const child: TypedNoteEntry = {
          path: v.parse(notePath, "Children/Child.md"),
          title: "Child",
          properties: { type: type === "location" ? "room" : type, parent: `../${parent.path}` },
        };

        const notes = [...members, child];
        const hierarchy = buildNoteHierarchy(notes);
        const roots = noteRail(notes, hierarchy).groups.flatMap((group) => group.roots);
        const visibleNotes = notesIn(roots);

        expect(visibleNotes).toHaveLength(notes.length);
        expect(new Set(visibleNotes.map(({ path }) => path))).toEqual(
          new Set(notes.map(({ path }) => path)),
        );

        for (const [index, member] of members.entries()) {
          expect(hierarchy.referenceFor(member.path)).toMatchObject({
            kind: "resolved",
            path: members[(index + 1) % cycleLength].path,
          });
          expect(hierarchy.placementFor(member.path)).toMatchObject({ kind: "cycle" });
          expect(roots.find(({ note }) => note.path === member.path)).toBeDefined();
        }

        expect(roots.find(({ note }) => note.path === parent.path)?.children).toMatchObject([
          { note: child, parent },
        ]);
      }),
    );
  },
);
