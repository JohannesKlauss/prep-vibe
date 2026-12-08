import fc from "fast-check";
import * as v from "valibot";
import { expect, test } from "vitest";
import { createAppUpdate, updateOfferId } from "./tauri-update";

const id = v.parse(updateOfferId, "57438d83-20fd-4229-9b04-52c56c00e8d0");

test("preserves the recovery path when the installer retained the previous app", async () => {
  await fc.assert(
    fc.asyncProperty(fc.string({ minLength: 1 }), async (path) => {
      const error = { kind: "previous-app-retained", path };
      const update = createAppUpdate(() => Promise.reject(error));

      expect(await update.install(id)).toBeFailure((reason) => expect(reason).toEqual(error));
    }),
  );
});

test("rejects malformed installation receipts and unknown native errors", async () => {
  const commands = [
    createAppUpdate(async () => ({ installed: true })),
    createAppUpdate(() => Promise.reject({ kind: "previous-app-retained", path: "" })),
  ];

  for (const update of commands) {
    expect(await update.install(id)).toBeFailure((error) =>
      expect(error).toEqual({ kind: "install-failed" }),
    );
  }
});

test("a synchronous transport failure still yields the asynchronous update outcome", async () => {
  const update = createAppUpdate(() => {
    throw new Error("Channel closed");
  });

  await update.check().then((outcome) => {
    expect(outcome).toBeFailure((error) => expect(error.kind).toBe("check-failed"));
  });
});
