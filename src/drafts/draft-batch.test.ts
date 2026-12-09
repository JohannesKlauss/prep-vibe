import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, revision, type EditStep } from "../workspace/campaign-workspace";
import { appendDraftEdit, settleSaveBatch, type DraftState } from "./draft-batch";

const initial = v.parse(revision, "a".repeat(64));

function insert(text: string): EditStep {
  return { changes: [{ fromUtf16: 0, toUtf16: 0, insertLf: text, lineEndings: [] }] };
}

function appendAll(state: DraftState, words: readonly string[]) {
  return words.reduce((draft, word) => appendDraftEdit(draft, insert(word)), state);
}

it("acknowledges exactly the sent prefix across saves, failures and retries", () => {
  const words = fc.array(fc.string({ minLength: 1 }), { maxLength: 4 });
  const cycle = fc.record({ before: words, during: words, success: fc.boolean() });
  fc.assert(
    fc.property(fc.array(cycle, { minLength: 1, maxLength: 20 }), (cycles) => {
      let state: DraftState = { kind: "ready", base: initial, pending: [] };
      let expected: string[] = [];

      for (const [index, cycle] of cycles.entries()) {
        state = appendAll(state, cycle.before);
        expected = expected.concat(cycle.before);

        if (!expected.length) continue;
        const sent = { base: state.base, steps: state.pending };
        state = appendAll({ ...state, kind: "saving" }, cycle.during);
        const saved = v.parse(revision, index.toString(16).padStart(64, "0"));

        const outcome = cycle.success
          ? Result.succeed({ revision: saved })
          : Result.fail({ kind: "write-failed" as const, message: "Full" });

        const decision = settleSaveBatch(state, sent, outcome);
        expect.assert(decision.kind === "settled");
        state = decision.state;
        expected = cycle.success ? cycle.during : expected.concat(cycle.during);
        expect(state.pending.map((step) => step.changes[0].insertLf)).toEqual(expected);
        expect(state.base).toBe(cycle.success ? saved : sent.base);
        expect(state.kind).toBe(cycle.success ? "ready" : "blocked");
      }
    }),
  );
});

it("stops on a conflict even when more edits are pending and ignores receipts superseded by a new base", () => {
  const conflict = {
    kind: "conflict",
    path: v.parse(notePath, "Room.md"),
    message: "The note changed on disk.",
  } as const;

  const steps = [insert("A")];
  const sent = { base: initial, steps };
  const saving: DraftState = { kind: "saving", base: initial, pending: steps };
  const outcome = Result.fail(conflict);
  expect(settleSaveBatch(saving, sent, outcome)).toMatchObject({
    kind: "settled",
    state: { kind: "blocked" },
  });
  expect(settleSaveBatch(appendDraftEdit(saving, insert("B")), sent, outcome)).toMatchObject({
    kind: "settled",
    state: { kind: "blocked", pending: [insert("A"), insert("B")] },
    status: { kind: "failed", error: conflict },
  });
  const newer = { ...saving, base: v.parse(revision, "b".repeat(64)) };
  expect(settleSaveBatch(newer, sent, Result.succeed({ revision: initial }))).toEqual({
    kind: "superseded",
  });
});
