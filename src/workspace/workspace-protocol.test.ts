import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath } from "./campaign-workspace";
import { creationError } from "./workspace-protocol";

const path = fc.uuid().map((id) => v.parse(notePath, `Notes/${id}.md`));

it("attributes an occupied path to the creation target and a linked edit conflict to the source", () => {
  fc.assert(
    fc.property(fc.uniqueArray(path, { minLength: 3, maxLength: 3 }), ([source, target, other]) => {
      const error = creationError(target, source);

      for (const received of [source, target, other]) {
        expect(v.is(error, { kind: "path-taken", path: received })).toBe(received === target);
        expect(
          v.is(error, { kind: "conflict", path: received, message: "The note changed." }),
        ).toBe(received === source);
      }
    }),
  );
});
