import { Result } from "@praha/byethrow";
import { Channel, invoke, type InvokeArgs } from "@tauri-apps/api/core";
import * as v from "valibot";

export const updateOfferId = v.pipe(v.string(), v.uuid(), v.brand("UpdateOfferId"));
const version = v.pipe(v.string(), v.regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/));
const updateOffer = v.strictObject({ id: updateOfferId, version });

const updateCheck = v.variant("kind", [
  v.strictObject({ kind: v.literal("disabled") }),
  v.strictObject({ kind: v.literal("current"), version }),
  v.strictObject({ kind: v.literal("available"), offer: updateOffer }),
]);

const updateError = v.union([
  v.strictObject({
    kind: v.picklist([
      "check-failed",
      "download-failed",
      "verification-failed",
      "install-failed",
      "busy",
      "stale-offer",
    ]),
  }),
  v.strictObject({
    kind: v.literal("previous-app-retained"),
    path: v.pipe(v.string(), v.nonEmpty()),
  }),
]);

type UpdateOfferId = v.InferOutput<typeof updateOfferId>;

export type UpdateOffer = v.InferOutput<typeof updateOffer>;

export type UpdateCheck = v.InferOutput<typeof updateCheck>;

export type UpdateError = v.InferOutput<typeof updateError>;

export interface AppUpdate {
  check(): Result.ResultAsync<UpdateCheck, UpdateError>;
  download(
    offerId: UpdateOfferId,
    onProgress: (percent: number) => void,
  ): Result.ResultAsync<void, UpdateError>;
  install(offerId: UpdateOfferId): Result.ResultAsync<void, UpdateError>;
}

const unit = v.pipe(
  v.null(),
  v.transform(() => undefined),
);

type InvokeUpdate = (command: string, args?: InvokeArgs) => ReturnType<typeof invoke>;

export function createAppUpdate(send: InvokeUpdate = invoke): AppUpdate {
  async function call<T>(
    command: string,
    schema: v.GenericSchema<unknown, T>,
    fallback: UpdateError,
    args?: InvokeArgs,
  ): Result.ResultAsync<T, UpdateError> {
    function parseReply(reply: Awaited<ReturnType<InvokeUpdate>>) {
      return Result.pipe(
        Result.parse(schema, reply),
        Result.mapError(() => fallback),
      );
    }

    return Result.pipe(
      Result.try({
        try: () => send(command, args),
        catch: (reason) => Result.unwrap(Result.parse(updateError, reason), fallback),
      }),
      Result.andThen(parseReply),
    );
  }

  return {
    check: () => call("check_for_update", updateCheck, { kind: "check-failed" }),
    download: (offerId, onProgress) =>
      call(
        "download_update",
        unit,
        { kind: "download-failed" },
        {
          offerId,
          progress: new Channel(onProgress),
        },
      ),
    install: (offerId) => call("install_update", unit, { kind: "install-failed" }, { offerId }),
  };
}
