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

it("keeps detached branches in place when their former parent is unchecked", () => {
  fc.assert(
    fc.property(fc.shuffledSubarray(paths, { minLength: paths.length }), (order) => {
      const plan = createPacketPlan(campaign, "Packet", order);

      const expected = order
        .filter((path) => path !== child && path !== branch)
        .flatMap((path) => (path === parent ? [parent, child] : [path]));

      const detached = editPacket(plan, { kind: "detach", path: child });
      expect(detached).toBeSuccess(({ roots }) => {
        expect(roots.map(({ path }) => path)).toEqual(expected);
      });

      const edited = Result.pipe(
        detached,
        Result.andThen((selection) =>
          editPacket(selection, { kind: "set-included", path: parent, included: false }),
        ),
      );

      expect(edited).toBeSuccess(({ outline, roots }) => {
        expect(outline.map(({ path }) => path)).toEqual(expected);
        expect(roots.map(({ path }) => path)).toEqual(expected.filter((path) => path !== parent));
        expect(outline.find((note) => note.path === parent)?.included).toBe(false);
        expect(roots.find((note) => note.path === child)?.children.map(({ path }) => path)).toEqual(
          [branch],
        );
      });
      expect(plan.roots.find((note) => note.path === parent)?.children[0]?.path).toBe(child);
    }),
  );
});

it("checks a note in place, keeps descendants attached on moves, and rejects cross-group moves", () => {
  const plan = createPacketPlan(campaign, "Packet", [active, parent, branch, other]);

  const checked = Result.pipe(
    editPacket(plan, { kind: "set-included", path: child, included: true }),
    Result.andThen((packet) =>
      editPacket(packet, { kind: "set-included", path: child, included: true }),
    ),
  );

  expect(checked).toBeSuccess((packet) => {
    expect([...flatten(packet.roots)]).toEqual([active, parent, child, branch, other]);
    expect(editPacket(packet, { kind: "move", path: child, before: other })).toBeFailure();
    expect(editPacket(packet, { kind: "move", path: parent, before: active })).toBeSuccess(
      ({ roots }) => expect([...flatten(roots)]).toEqual([parent, child, active, branch, other]),
    );
  });
});

it("only prints independently checked descendants and leaves the visible hierarchy in place", () => {
  fc.assert(
    fc.property(fc.shuffledSubarray(paths, { minLength: paths.length }), (order) => {
      const plan = createPacketPlan(campaign, "Packet", order);
      const unchecked = editPacket(plan, { kind: "set-included", path: parent, included: false });

      expect(unchecked).toBeSuccess((selection) => {
        expect([...flatten(selection.outline)]).toEqual([...flatten(plan.outline)]);
        expect([...flatten(selection.roots)]).toEqual(
          order.filter((path) => path === active || path === other),
        );
        expect(
          editPacket(selection, { kind: "set-included", path: child, included: true }),
        ).toBeSuccess(({ outline, roots }) => {
          expect([...flatten(outline)]).toEqual([...flatten(plan.outline)]);
          expect(roots.find(({ path }) => path === child)).toMatchObject({ children: [] });
          expect([...flatten(roots)]).not.toContain(branch);
        });
      });
    }),
  );
});

it("keeps excluded branches out when a discovery retry proposes them again", () => {
  fc.assert(
    fc.property(fc.shuffledSubarray(paths, { minLength: paths.length }), (order) => {
      const plan = createPacketPlan(campaign, "Packet", [active, parent, child, branch]);
      const discovered = createPacketPlan(campaign, "Packet", order);
      const edited = editPacket(plan, { kind: "set-included", path: parent, included: false });

      expect(edited).toBeSuccess((selection) => {
        expect(
          PacketPlan.addDiscovered(selection, discovered).roots.map(({ path }) => path),
        ).toEqual([active, other]);
      });
    }),
  );
});
