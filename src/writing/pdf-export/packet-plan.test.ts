import { Result } from "@praha/byethrow";
import fc from "fast-check";
import { expect, it } from "vitest";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type Campaign,
  type NotePath,
} from "../../workspace/campaign-workspace";
import { createPacketPlan, editPacket, PacketPlan, type PacketNote } from "./packet-plan";
import { packetDiscovery } from "./packet-sources";

const paths = ["Active", "Parent", "Child", "Branch", "Other"].map((name) =>
  v.parse(notePath, `Notes/${name}.md`),
);

const [active, parent, child, branch, other] = paths;

const campaign: Campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes: paths
    .map((path) => ({ path, title: path, properties: { type: "location" } }))
    .map((note) => ({
      ...note,
      properties: {
        type: "location",
        parent: note.path === child ? "Parent.md" : note.path === branch ? "Child.md" : "",
      },
    })),
  pdfs: [],
  createDirectories: defaultCreateDirectories,
};

function* flatten(nodes: readonly PacketNote[]): Generator<NotePath> {
  for (const note of nodes) {
    yield note.path;
    yield* flatten(note.children);
  }
}

it("discovers each reachable path once in breadth-first order", () => {
  const links = fc.array(fc.integer({ min: 0, max: paths.length - 1 }), { maxLength: 10 });
  fc.assert(
    fc.property(fc.array(links, { minLength: paths.length, maxLength: paths.length }), (rows) => {
      const graph = new Map(paths.map((path, index) => [path, rows[index].map((n) => paths[n])]));
      const discovered = [];
      const visit = packetDiscovery(active);

      for (let next = visit.next(); !next.done; next = visit.next(graph.get(next.value) ?? [])) {
        discovered.push(next.value);
      }

      const expected = [active];
      let level = [active];

      while (level.length) {
        level = [...new Set(level.flatMap((path) => graph.get(path) ?? []))].filter(
          (path) => !expected.includes(path),
        );
        expected.push(...level);
      }

      expect(discovered).toEqual(expected);
    }),
  );
});

it("keeps a detached branch and independent notes when an old parent is excluded", () => {
  fc.assert(
    fc.property(fc.shuffledSubarray(paths, { minLength: paths.length }), (order) => {
      const plan = createPacketPlan(campaign, "Packet", order);

      const edited = Result.pipe(
        editPacket(plan, { kind: "detach", path: child }),
        Result.andThen((detached) => editPacket(detached, { kind: "exclude", path: parent })),
      );

      expect(edited).toBeSuccess(({ roots }) => {
        expect([...flatten(roots)]).toEqual([
          ...order.filter((path) => path === active || path === other),
          child,
          branch,
        ]);
        expect(roots.at(-1)).toMatchObject({ path: child, level: 2, children: [{ path: branch }] });
      });
      expect(plan.roots.find((note) => note.path === parent)?.children[0]?.path).toBe(child);
    }),
  );
});

it("adds a note once, keeps descendants attached on root moves, and rejects cross-group moves", () => {
  const plan = createPacketPlan(campaign, "Packet", [active, parent, branch, other]);

  const added = Result.pipe(
    editPacket(plan, { kind: "add", path: child }),
    Result.andThen((packet) => editPacket(packet, { kind: "add", path: child })),
  );

  expect(added).toBeSuccess((packet) => {
    expect([...flatten(packet.roots)]).toEqual([active, parent, child, branch, other]);
    expect(editPacket(packet, { kind: "move", path: child, before: other })).toBeFailure();
    expect(editPacket(packet, { kind: "move", path: parent, before: active })).toBeSuccess(
      ({ roots }) => expect([...flatten(roots)]).toEqual([parent, child, active, branch, other]),
    );
  });
});

it("keeps excluded branches out when a discovery retry proposes them again", () => {
  fc.assert(
    fc.property(fc.shuffledSubarray(paths, { minLength: paths.length }), (order) => {
      const plan = createPacketPlan(campaign, "Packet", [active, parent, child, branch]);
      const discovered = createPacketPlan(campaign, "Packet", order);
      const edited = editPacket(plan, { kind: "exclude", path: parent });

      expect(edited).toBeSuccess((selection) => {
        expect(
          PacketPlan.addDiscovered(selection, discovered).roots.map(({ path }) => path),
        ).toEqual([active, other]);
      });
    }),
  );
});
